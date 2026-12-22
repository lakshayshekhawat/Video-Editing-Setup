const OLLAMA_URL = "http://127.0.0.1:11434";

export async function checkOllamaStatus(preferredModel = "llama3.2:3b") {
  try {
    const res = await fetch(`${OLLAMA_URL}/api/tags`, { signal: AbortSignal.timeout(2500) });
    if (!res.ok) return { running: false, models: [] };
    const data = await res.json();
    const models = (data.models || []).map((m) => m.name);
    return {
      running: true,
      models,
      hasPreferred: models.some((m) => m.startsWith(preferredModel.split(":")[0])),
    };
  } catch {
    return { running: false, models: [] };
  }
}

async function generateJsonWithOllama(model, prompt) {
  const res = await fetch(`${OLLAMA_URL}/api/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      prompt,
      format: "json",
      stream: false,
      options: { temperature: 0.3 },
    }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) {
    throw new Error(`Ollama returned ${res.status}`);
  }
  const data = await res.json();
  const text = (data.response || "").trim();
  return JSON.parse(text);
}

function buildDeterministicShots(visualItems, totalDurationSec, style, musicBeats) {
  if (!visualItems.length) {
    throw new Error("Please add at least one video clip or picture.");
  }
  const minShot = Math.max(0.9, style.pacing?.minShotSec || 1.3);
  const maxShot = Math.max(minShot + 0.5, style.pacing?.maxShotSec || 2.8);
  const motions = ["zoom-in", "zoom-out", "pan-left", "pan-right"];

  const shots = [];
  let cursor = 0;
  let idx = 0;
  const onsets = (musicBeats?.onsets || []).filter((t) => t > 0.6);

  while (cursor < totalDurationSec - 0.25 && idx < 40) {
    const item = visualItems[idx % visualItems.length];
    const remaining = totalDurationSec - cursor;
    let dur = Math.min(maxShot, Math.max(minShot, (minShot + maxShot) / 2));

    // Snap cut to nearest musical beat onset when available
    if (onsets.length) {
      const targetEnd = cursor + dur;
      const nearBeat = onsets.find((b) => b >= cursor + minShot && b <= cursor + maxShot + 0.35);
      if (nearBeat && nearBeat - cursor >= 0.8) {
        dur = Number((nearBeat - cursor).toFixed(2));
      } else if (targetEnd > totalDurationSec) {
        dur = remaining;
      }
    }

    if (remaining <= maxShot + 0.4) {
      dur = remaining;
    }

    if (!item.isImage && item.duration > 0) {
      const maxStart = Math.max(0, item.duration - dur);
      const startCycle = ((Math.floor(idx / visualItems.length) * 1.7) % Math.max(0.1, maxStart || 0.1));
      const srcStart = item.duration > dur ? Number(Math.min(maxStart, startCycle).toFixed(2)) : 0;
      const actualDur = Number(Math.min(dur, Math.max(0.6, item.duration - srcStart)).toFixed(2));
      shots.push({
        mediaId: item.id,
        sourceStartSec: srcStart,
        durationSec: actualDur,
        motion: actualDur > 2.8 && style.pacing?.punchIn ? "punch-in" : "static",
        reason: `Clip segment from ${item.filename}`,
      });
      cursor += actualDur;
    } else {
      const actualDur = Number(Math.max(0.8, Math.min(dur, remaining)).toFixed(2));
      shots.push({
        mediaId: item.id,
        sourceStartSec: 0,
        durationSec: actualDur,
        motion: motions[idx % motions.length],
        reason: `Animated photo ${item.filename}`,
      });
      cursor += actualDur;
    }
    idx++;
  }

  return shots;
}

export async function planReelOffline({
  ollamaModel = "llama3.2:3b",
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
}) {
  const visualItems = mediaItems.filter((m) => m.role !== "music" && m.role !== "voiceover" && m.role !== "line_vo" && (m.isImage || m.hasVideo));
  const totalDur =
    (audioMode === "voiceover" || audioMode === "talking") && transcript?.audio_duration_secs > 1
      ? Number(transcript.audio_duration_secs.toFixed(2))
      : Number(targetDurationSec || 24);

  const shots = buildDeterministicShots(visualItems, totalDur, style, musicBeats);
  const actualDuration = Number(shots.reduce((acc, s) => acc + s.durationSec, 0).toFixed(2));

  let creative = null;
  let provider = "local-rules";

  const ollama = await checkOllamaStatus(ollamaModel);
  if (ollama.running) {
    try {
      const prompt = `You are editing a ${actualDuration}s vertical Instagram Reel in the "${style.name}" style.
Story note: "${storyPrompt || "Highlights from my clips and photos"}"
Day: "${dayNumber || ""}", Stat: "${statLabel || ""}", Audio mode: "${audioMode}", Language: "${language}".
${transcript?.text ? `Transcript: "${transcript.text.slice(0, 700)}"` : ""}
Media items: ${visualItems.map((m) => `${m.filename} (${m.isImage ? "photo" : `${m.duration.toFixed(1)}s clip`})`).join(", ")}

Return ONLY JSON:
{
  "title": "short reel title",
  "narrationScript": "${audioMode === "tts" ? `natural ${Math.round(actualDuration * 2.1)} word voiceover script` : ""}",
  "hookPre": "3-4 WORD HOOK START",
  "hookKey": "1-2 WORD HIGHLIGHT",
  "kicker": "SHORT TAG",
  "chapterHeadline": "MID REEL CHAPTER TITLE",
  "takeawayHeadline": "SHORT FINAL TAKEAWAY",
  "cue1": "2-3 WORD CUE",
  "cue2": "2-3 WORD CUE",
  "captionLines": ["Short line 1", "Short line 2", "Short line 3", "Short line 4"]
}`;
      creative = await generateJsonWithOllama(ollamaModel, prompt);
      provider = `ollama:${ollamaModel}`;
    } catch {
      creative = null;
    }
  }

  const promptWords = (storyPrompt || "Daily Moments").trim().split(/\s+/).filter(Boolean);
  const fallbackPre = promptWords.slice(0, 4).join(" ").toUpperCase() || "HERE IS THE";
  const fallbackKey = promptWords.slice(4, 6).join(" ").toUpperCase() || "HIGHLIGHT";

  const hookDur = Math.min(style.pacing?.hookDurationSec || 1.8, actualDuration * 0.35);
  const cards = [];
  if (actualDuration >= 5) {
    cards.push({
      type: "chapter",
      startSec: Number(Math.min(actualDuration - 3, hookDur + 0.4).toFixed(2)),
      durationSec: 2.5,
      kicker: dayNumber ? `DAY ${dayNumber}` : (creative?.kicker || "STORY"),
      headline: creative?.chapterHeadline || (storyPrompt ? storyPrompt.slice(0, 36) : "THE SETUP"),
      subline: "",
    });
  }
  if (statLabel) {
    cards.push({
      type: "stat",
      startSec: Number(Math.max(3.5, actualDuration * 0.56).toFixed(2)),
      durationSec: 2.6,
      kicker: "KEY NUMBER",
      headline: statLabel,
      subline: creative?.takeawayHeadline || "",
    });
  } else if (actualDuration >= 9) {
    cards.push({
      type: "takeaway",
      startSec: Number(Math.max(4.5, actualDuration - 4.2).toFixed(2)),
      durationSec: 2.4,
      kicker: "TAKEAWAY",
      headline: creative?.takeawayHeadline || "KEEP SHOWING UP",
      subline: "",
    });
  }

  const rawLines = creative?.captionLines?.length
    ? creative.captionLines
    : [storyPrompt || "Captured in the moment", "Every frame tells the story", "Wait for the finish"];
  const captionLines = [];
  if (!transcript?.words?.length) {
    const step = actualDuration / Math.max(1, rawLines.length);
    rawLines.forEach((line, i) => {
      const words = String(line).split(/\s+/).filter(Boolean);
      captionLines.push({
        startSec: Number((i * step + 0.2).toFixed(2)),
        endSec: Number(((i + 1) * step - 0.15).toFixed(2)),
        text: String(line),
        highlightWord: words[words.length - 1] || "",
      });
    });
  }

  const sfxCues = [];
  if (actualDuration > 2.2) sfxCues.push({ timeSec: Number(hookDur.toFixed(2)), sound: "whoosh-cinematic-fast.wav" });
  if (cards[0]) sfxCues.push({ timeSec: cards[0].startSec, sound: "click-select.wav" });
  if (cards[1]) sfxCues.push({ timeSec: cards[1].startSec, sound: "pop-long.wav" });

  return {
    provider,
    plan: {
      title: creative?.title || (storyPrompt ? storyPrompt.slice(0, 40) : "My Reel"),
      narrationScript:
        audioMode === "tts"
          ? creative?.narrationScript ||
            `${storyPrompt || "Here is a quick look at what we captured."} Watch how everything comes together.`
          : "",
      hook: {
        kicker: dayNumber ? `DAY ${dayNumber}` : (creative?.kicker || style.name.toUpperCase().slice(0, 18)),
        pre: creative?.hookPre || fallbackPre,
        key: creative?.hookKey || fallbackKey,
        durationSec: hookDur,
      },
      shots,
      cards,
      cues:
        actualDuration >= 8
          ? [
              { startSec: Number((actualDuration * 0.4).toFixed(2)), durationSec: 1.4, text: creative?.cue1 || "WATCH THIS" },
              { startSec: Number((actualDuration * 0.72).toFixed(2)), durationSec: 1.4, text: creative?.cue2 || "LOCKED IN" },
            ]
          : [],
      captionLines,
      sfxCues,
      coverHint: {
        timeSec: Number(Math.min(actualDuration * 0.5, 2.0).toFixed(2)),
        headline: `${creative?.hookPre || fallbackPre} ${creative?.hookKey || fallbackKey}`.trim(),
        highlightWord: creative?.hookKey || fallbackKey,
      },
    },
  };
}

export async function revisePlanOffline({ ollamaModel = "llama3.2:3b", currentPlan, feedback }) {
  const ollama = await checkOllamaStatus(ollamaModel);
  if (ollama.running) {
    try {
      const prompt = `Apply the user's feedback to this reel JSON. Keep valid mediaIds.
Feedback: "${feedback}"
Current JSON: ${JSON.stringify(currentPlan)}
Return ONLY valid JSON.`;
      const updated = await generateJsonWithOllama(ollamaModel, prompt);
      return { provider: `ollama:${ollamaModel}`, plan: updated };
    } catch {
      // fall through
    }
  }
  // Simple deterministic tweaks based on keywords if Ollama fails
  const next = JSON.parse(JSON.stringify(currentPlan));
  const lower = feedback.toLowerCase();
  if (Array.isArray(next.beats)) {
    const speedFactor = /faster|shorter|quicker|snappier/.test(lower) ? 0.8 : /slower|longer/.test(lower) ? 1.22 : 1.0;
    if (speedFactor !== 1.0) {
      next.beats = next.beats.map((b) => ({
        ...b,
        durationSec: Number(Math.max(1.0, b.durationSec * speedFactor).toFixed(2)),
        pauseAfterSec: Number(Math.max(0.1, (b.pauseAfterSec || 0.2) * speedFactor).toFixed(2)),
      }));
    }
    const ctaMatch = feedback.match(/(?:end\s*card|cta|closing)\s*(?:to|:)\s*["'\u201c]?([^"'\u201d\n]+)["'\u201d]?/i);
    if (ctaMatch?.[1] && next.beats.length) {
      const last = next.beats[next.beats.length - 1];
      last.spokenLine = ctaMatch[1].trim();
      last.caption = ctaMatch[1].trim();
    }
    const claudeMatch = feedback.match(/claude\s*(?:says?|line|to|:)\s*["'\u201c]([^"'\u201d\n]+)["'\u201d]/i);
    if (claudeMatch?.[1]) {
      const cBeat = next.beats.find((b) => b.speaker === "claude");
      if (cBeat) {
        cBeat.spokenLine = claudeMatch[1].trim();
        cBeat.caption = claudeMatch[1].trim();
      }
    }
    return { provider: "local-rules", plan: next };
  }
  if (Array.isArray(next.shots)) {
    if (lower.includes("faster")) {
      next.shots = next.shots.map((s) => ({ ...s, durationSec: Number(Math.max(0.9, s.durationSec * 0.78).toFixed(2)) }));
    } else if (lower.includes("slower")) {
      next.shots = next.shots.map((s) => ({ ...s, durationSec: Number((s.durationSec * 1.25).toFixed(2)) }));
    }
  }
  if (lower.includes("hook") && next.hook) {
    const m = feedback.match(/hook\s*(?:to|:)\s*["']?([^"'\n]+)["']?/i);
    if (m?.[1]) {
      const words = m[1].trim().split(/\s+/);
      next.hook.pre = words.slice(0, Math.max(1, words.length - 1)).join(" ").toUpperCase();
      next.hook.key = (words[words.length - 1] || "").toUpperCase();
    }
  }
  return { provider: "local-rules", plan: next };
}

export async function analyzeStyleOffline({ ollamaModel = "llama3.2:3b", styleName, notes, refAnalyses }) {
  const first = refAnalyses[0]?.metrics || {};
  const palette = first.palette || ["#111318", "#ffffff", "#ffd400", "#f26a1b"];
  const avgShot = first.avgShotSec || 2.0;
  const bright = first.avgBrightness || 120;
  const isBright = bright > 130;

  let aiEnhancement = null;
  let provider = "local-cv";
  const ollama = await checkOllamaStatus(ollamaModel);
  if (ollama.running) {
    try {
      const prompt = `Create a short reel style profile JSON for "${styleName}".
Measured reference stats: avg shot ${avgShot}s, cut count ${first.cutCount || 6}, brightness ${bright}/255, palette ${palette.join(", ")}.
User notes: "${notes || ""}".
Return ONLY JSON:
{
  "description": "2 concise sentences",
  "captionStyle": "outline | dark-strip | pill | clean",
  "cardVariant": "paper-grid | dark-glass | clean-editorial | bold-minimal",
  "rules": ["rule 1", "rule 2", "rule 3"]
}`;
      aiEnhancement = await generateJsonWithOllama(ollamaModel, prompt);
      provider = `local-cv+${ollamaModel}`;
    } catch {
      aiEnhancement = null;
    }
  }

  return {
    provider,
    style: {
      name: styleName,
      description:
        aiEnhancement?.description ||
        `Extracted from ${refAnalyses.length} reference reel(s): ~${avgShot}s average cuts with ${isBright ? "bright" : "moody"} contrast.`,
      palette: {
        bg: "#0b0d10",
        primaryText: "#FFFFFF",
        accent: palette[2] || "#FFD400",
        outline: "#000000",
        cardBg: isBright ? "#efe9dc" : "#101622",
        cardText: isBright ? "#17130e" : "#FFFFFF",
        cardBorder: palette[1] || "#f26a1b",
      },
      typography: {
        displayFont: "Montserrat",
        bodyFont: "Montserrat",
        uppercaseHeadlines: true,
        captionStyle: aiEnhancement?.captionStyle || "outline",
        captionPosition: "lower-third",
        captionSizePx: 56,
      },
      pacing: {
        hookDurationSec: 1.8,
        minShotSec: Number(Math.max(0.9, avgShot * 0.65).toFixed(2)),
        maxShotSec: Number(Math.min(4.5, Math.max(1.8, avgShot * 1.4)).toFixed(2)),
        punchIn: true,
        photoMotion: "zoom-in",
        transitionStyle: "hard-cut",
      },
      cards: {
        variant: aiEnhancement?.cardVariant || (isBright ? "paper-grid" : "dark-glass"),
        types: ["hook", "chapter", "stat", "takeaway"],
        position: "upper",
      },
      colorGrade: "eq=contrast=1.10:saturation=1.18:gamma=0.98,unsharp=5:5:0.5",
      audio: {
        maxSfx: 6,
        musicDuckVolume: 0.22,
      },
      rules: aiEnhancement?.rules || [
        `Average cut pace around ${avgShot}s per shot`,
        "Hold punch-in motion on shots longer than 3 seconds",
        "Keep captions in the lower-third safe zone above Instagram UI",
      ],
    },
  };
}

export async function planSlidesOffline({
  ollamaModel = "llama3.2:3b",
  mediaItems,
  style,
  format,
  slideCount,
  language,
  storyPrompt,
  statLabel,
  dayNumber,
}) {
  const visuals = mediaItems.filter((m) => m.role !== "music" && m.role !== "voiceover" && m.role !== "line_vo" && (m.isImage || m.hasVideo));
  const targetSlides = format === "photo-post" ? 1 : Math.max(2, Math.min(7, Number(slideCount) || 4));
  let aiSlides = null;
  let provider = "local-rules";

  const ollama = await checkOllamaStatus(ollamaModel);
  if (ollama.running) {
    try {
      const prompt = `Plan a ${targetSlides}-slide Instagram ${format} in "${style.name}" style (${language}).
Story: "${storyPrompt || "Daily highlight"}", Day: "${dayNumber || ""}", Stat: "${statLabel || ""}".
Return ONLY JSON:
{
  "title": "short title",
  "slides": [
    { "kicker": "TAG", "headline": "3-6 WORD HEADLINE", "highlightWord": "WORD", "body": "Short 8-12 word caption" }
  ]
}`;
      const res = await generateJsonWithOllama(ollamaModel, prompt);
      if (Array.isArray(res?.slides) && res.slides.length) {
        aiSlides = res;
        provider = `ollama:${ollamaModel}`;
      }
    } catch {
      aiSlides = null;
    }
  }

  const baseWords = (storyPrompt || "Daily Highlights").trim().split(/\s+/).filter(Boolean);
  const defaultHeadline = baseWords.slice(0, 5).join(" ").toUpperCase() || "TODAY'S HIGHLIGHT";
  const slides = [];
  for (let i = 0; i < targetSlides; i++) {
    const item = visuals[i % Math.max(1, visuals.length)];
    const aiS = aiSlides?.slides?.[i];
    const isFirst = i === 0;
    const isLast = targetSlides > 1 && i === targetSlides - 1;
    slides.push({
      mediaId: item?.id || "",
      frameTimeSec: item && !item.isImage ? Number(Math.min(1.2, Math.max(0.2, item.duration * 0.35)).toFixed(2)) : 0,
      kicker: aiS?.kicker || (dayNumber ? `DAY ${dayNumber}` : isFirst ? "HOOK" : isLast ? "TAKEAWAY" : `PART ${i + 1}`),
      headline:
        aiS?.headline ||
        (isFirst
          ? defaultHeadline
          : isLast && statLabel
            ? statLabel
            : isLast
              ? "SAVE & TRY THIS"
              : `STEP ${i}`),
      highlightWord: aiS?.highlightWord || baseWords[Math.min(baseWords.length - 1, 2)] || "THIS",
      body:
        aiS?.body ||
        (isFirst
          ? storyPrompt || "Swipe through to see the full breakdown."
          : isLast
            ? "Follow along for the next one."
            : "Every detail matters when building consistently."),
      characterPose: i === 0 ? "lakshay" : isLast ? "both" : "lakshay",
    });
  }

  return {
    provider,
    plan: {
      title: aiSlides?.title || (storyPrompt ? storyPrompt.slice(0, 40) : "My Post"),
      slides,
    },
  };
}

export function estimateDialogueDuration({
  storyPrompt = "",
  format = "ai-video",
  castMode = "both",
  audioMode = "tts",
  projMedia = [],
  lineVoices = {},
  targetDurationSec = 25,
} = {}) {
  const target = Math.max(5, Number(targetDurationSec) || 25);
  if (audioMode === "voiceover") {
    const vo = projMedia.find((m) => m.role === "voiceover");
    const dur = vo?.duration ? Number(vo.duration.toFixed(1)) : target;
    const suggested = Math.ceil(dur);
    return {
      naturalDurationSec: dur,
      targetDurationSec: target,
      suggestedDurationSec: suggested,
      exceedsTarget: dur > target + 1.5,
      recordedLinesCount: vo ? 1 : 0,
      aiLinesCount: 0,
    };
  }

  const lines = parseScriptLinesForUi({ storyPrompt, format, castMode });
  const lineVoMap = new Map();
  for (const m of projMedia) {
    if (m.role === "line_vo" && m.lineIndex !== undefined && m.lineIndex !== null) {
      lineVoMap.set(Number(m.lineIndex), m);
    }
  }

  let total = 0;
  let recordedLinesCount = 0;
  let aiLinesCount = 0;

  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (ln.silent) {
      total += 2.0;
      continue;
    }
    const ov = lineVoices[String(i)] || lineVoices[i] || {};
    const effSpeaker = ov.speaker || ln.speaker || "lakshay";
    const isUser =
      audioMode === "hybrid" &&
      (ov.mode ? ov.mode === "record" : ln.hasExplicitSpeaker || format === "ai-video" ? effSpeaker === "lakshay" : i % 2 === 0);
    const custom = isUser ? lineVoMap.get(i) : null;
    if (custom && custom.duration > 0) {
      // Silence trim typically shaves ~0.35s of head/tail air cleanly
      total += Math.max(0.6, custom.duration - 0.35) + (effSpeaker === "claude" ? 0.32 : 0.2);
      recordedLinesCount++;
    } else {
      const words = String(ln.text || "").split(/\s+/).filter(Boolean).length;
      const speechEst = Math.max(1.2, words / 2.45);
      total += speechEst + (effSpeaker === "claude" ? 0.36 : 0.22);
      aiLinesCount++;
    }
  }

  const naturalDurationSec = Number(total.toFixed(1));
  const suggestedDurationSec = Math.ceil(naturalDurationSec);
  return {
    naturalDurationSec,
    targetDurationSec: target,
    suggestedDurationSec,
    exceedsTarget: naturalDurationSec > target + 1.5,
    recordedLinesCount,
    aiLinesCount,
    lineCount: lines.length,
  };
}

export function parseScriptLinesForUi({ storyPrompt = "", format = "ai-video", castMode = "both" } = {}) {
  const raw = String(storyPrompt || "").trim();
  if (format === "paper-cut" || format === "reel") {
    const rawLines = raw
      .replace(/\r/g, "")
      .replace(/\[[^\]]*\]/g, " ")
      .split(/\n+/)
      .map((l) => l.trim())
      .filter(Boolean);
    const segments = rawLines.length >= 2 ? rawLines : raw.split(/\n+|(?<=[.!?])\s+/).filter(Boolean);
    return segments.slice(0, 14).map((s, idx) => {
      const m = /^(lakshay|me|user|you|claude|announcement|narrator|system|voice)\s*:\s*(.+)$/i.exec(s);
      let speaker = "announcement";
      let text = s;
      if (m) {
        const tag = m[1].toLowerCase();
        speaker = /^(me|user|you|lakshay)$/.test(tag) ? "lakshay" : /^(claude)$/.test(tag) ? "claude" : "announcement";
        text = m[2];
      } else {
        speaker = idx % 2 === 0 ? "lakshay" : "announcement";
      }
      text = text.replace(/^[\u201c"']+|[\u201d"']+$/g, "").trim();
      return { index: idx, speaker, text, silent: false, hasExplicitSpeaker: Boolean(m) };
    }).filter((x) => x.text);
  }
  const { parsedScript } = parseAiScriptMeta({ rawText: raw, castMode });
  return parsedScript.slice(0, 24).map((item, idx) => {
    let spk = item.speaker || (castMode === "both" ? (idx % 3 === 2 ? "claude" : "lakshay") : castMode);
    if (castMode !== "both" && spk !== "announcement") spk = castMode;
    return {
      index: idx,
      speaker: spk,
      text: item.text,
      silent: Boolean(item.silent) || (idx === parsedScript.length - 1 && /comment\s+\w+|follow\s+@/i.test(item.text)),
    };
  });
}

function parseAiScriptMeta({ rawText, castMode = "both" }) {
  // Extract explicit sticker progression if present: "Keyword stickers: A -> B -> C"
  let globalStickers = [];
  const cleanRaw = String(rawText || "")
    .replace(/\r/g, "")
    .replace(/\[([^\]]+)\]/gs, (_, inner) => `[${inner.replace(/\s*\n\s*/g, " ").trim()}]`)
    .trim();
  const stickerMatch = cleanRaw.match(/keyword\s+stickers\s*:\s*([^\n.]+)/i);
  if (stickerMatch?.[1]) {
    globalStickers = stickerMatch[1]
      .split(/→|->|,/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  const stitchedLines = [];
  for (const rawLine of cleanRaw.split(/\n+/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const startsNewBlock =
      /^\[/.test(line) ||
      /^[\u201c"]/.test(line) ||
      /^(lakshay|me|user|you|claude|announcement|system|voice|narrator|reel\s+script|script|title|keyword\s+stickers|yellow\s+\d|captions?\s*)\b/i.test(line);
    if (!startsNewBlock && stitchedLines.length > 0 && !/[\]\u201d"]$/.test(stitchedLines[stitchedLines.length - 1])) {
      stitchedLines[stitchedLines.length - 1] = `${stitchedLines[stitchedLines.length - 1]} ${line}`;
    } else {
      stitchedLines.push(line);
    }
  }

  const parsedScript = [];
  let pendingCue = null;

  const parseCueMeta = (text) => {
    const lower = text.toLowerCase();
    const isEndcard = /end\s*card|caption\s*only/i.test(lower);
    let speaker = null;
    if (/announcement|system|voice\s+announcement|another\s+terminal/i.test(lower)) speaker = "announcement";
    else if (/\bclaude\b/i.test(lower) && !/\blakshay\b/i.test(lower)) speaker = "claude";
    else if (/\b(lakshay|me|user)\b/i.test(lower)) speaker = "lakshay";
    else if (/\bclaude\b/i.test(lower)) speaker = "claude";

    const stMatch = text.match(/(?:keyword\s+)?sticker\s+([A-Za-z0-9 _-]+?)(?=[.:,\n]|$)/i);
    const sticker = stMatch ? stMatch[1].trim() : "";

    let emotion = "";
    if (/frustrat|overwhelm|annoy|spin/i.test(lower)) emotion = "frustrated";
    else if (/defeat|sigh/i.test(lower)) emotion = "defeated";
    else if (/calm|relax|smile|friendly/i.test(lower)) emotion = "relaxed";
    else if (/surpris|shock|wait/i.test(lower)) emotion = "surprised";
    else if (/deadpan|blink|smug/i.test(lower)) emotion = "deadpan";

    let activeTerminal = "";
    if (/\bPM\b/.test(text)) activeTerminal = "PM";
    else if (/\bQA\b/.test(text)) activeTerminal = "QA";
    else if (/frontend/i.test(text)) activeTerminal = "FRONTEND";
    else if (/backend/i.test(text)) activeTerminal = "BACKEND";
    else if (/designer/i.test(text)) activeTerminal = "DESIGNER";
    else if (/lead/i.test(text)) activeTerminal = "LEAD";
    else if (/terminal|screen|monitor/i.test(lower)) activeTerminal = "ALL";

    let camera = "";
    if (/walk|pacing|pace|stride|stroll|across/i.test(lower)) camera = "walking-wide";
    else if (/over[- ]?laptop|laptop/i.test(lower) && !/close/i.test(lower)) camera = "over-laptop";
    else if (/to camera|close/i.test(lower)) camera = speaker === "claude" ? "claude-closeup" : "lakshay-closeup";
    else if (/at desk|sitting|chair|table/i.test(lower)) camera = "desk-shot";
    else if (/beside|two/i.test(lower)) camera = "two-shot";

    let action = "";
    if (/walk|pacing|pace|stride|stroll/i.test(lower)) action = "walking";
    else if (/typ|coding|code|keyboard/i.test(lower)) action = "typing";
    else if (/sit|sitting|chair|at desk|table|laptop/i.test(lower)) action = "sitting";
    else if (/stand|leaning/i.test(lower)) action = "standing";

    const isSlowBlink = /slow\s*blink|blink/i.test(lower);
    const isSmug = /smug/i.test(lower);
    return { speaker, sticker, emotion, activeTerminal, camera, action, isEndcard, isSlowBlink, isSmug };
  };

  for (const line of stitchedLines) {
    if (/^(reel\s+script|script|title|keyword\s+stickers|yellow\s+\d|captions?\s*:)/i.test(line)) {
      continue;
    }
    const bracketOnly = /^\[(.+)\]$/.exec(line);
    if (bracketOnly) {
      const meta = parseCueMeta(bracketOnly[1]);
      pendingCue = pendingCue ? { ...pendingCue, ...Object.fromEntries(Object.entries(meta).filter(([, v]) => v)) } : meta;
      continue;
    }
    const spkColon = /^(lakshay|me|user|you|claude|announcement|system|voice|narrator)\s*(?:\([^)]*\))?\s*:\s*(.+)$/i.exec(line);
    if (spkColon) {
      const rawPrefix = spkColon[1].toLowerCase();
      const spk = /^(announcement|system|voice|narrator)$/.test(rawPrefix)
        ? "announcement"
        : /^(me|user|you|lakshay)$/.test(rawPrefix)
          ? "lakshay"
          : rawPrefix;
      const inlineNote = (spkColon[0].match(/\(([^)]*)\)/)?.[1] || "") + " " + (spkColon[2].match(/\[([^\]]*)\]/)?.[1] || "");
      const meta = inlineNote.trim() ? parseCueMeta(inlineNote) : {};
      const cleaned = spkColon[2]
        .replace(/\[[^\]]*\]|\([^)]*\)/g, "")
        .replace(/^[\u201c\u201d"']+|[\u201c\u201d"']+$/g, "")
        .trim();
      if (cleaned) {
        parsedScript.push({
          ...(pendingCue || {}),
          ...Object.fromEntries(Object.entries(meta).filter(([, v]) => v)),
          speaker: spk,
          text: cleaned,
        });
      }
      pendingCue = null;
      continue;
    }
    const quoteOnly = /^[\u201c"](.+)[\u201d"]$/.exec(line);
    if (quoteOnly) {
      const spoken = quoteOnly[1].replace(/\[[^\]]*\]/g, "").trim();
      const cue = pendingCue || {};
      parsedScript.push({
        speaker: cue.speaker || "lakshay",
        text: spoken,
        sticker: cue.sticker || "",
        emotion: cue.emotion || "",
        activeTerminal: cue.activeTerminal || "",
        camera: cue.camera || "",
        action: cue.action || "",
        silent: Boolean(cue.isEndcard),
        isSlowBlink: Boolean(cue.isSlowBlink),
        isSmug: Boolean(cue.isSmug),
      });
      pendingCue = null;
      continue;
    }
    if (
      line.endsWith(":") ||
      /\b(lakshay|claude|terminal|end card|announcement|sticker|at desk|floating beside|close-?up|zoom|camera|spinning between|flashing|caption only|cut to|scene|sitting|chair|walking|laptop|table|typing)\b/i.test(line)
    ) {
      const meta = parseCueMeta(line);
      pendingCue = pendingCue
        ? {
            speaker: meta.speaker || pendingCue.speaker,
            sticker: meta.sticker || pendingCue.sticker,
            emotion: meta.emotion || pendingCue.emotion,
            activeTerminal: meta.activeTerminal || pendingCue.activeTerminal,
            camera: meta.camera || pendingCue.camera,
            action: meta.action || pendingCue.action,
            isEndcard: meta.isEndcard || pendingCue.isEndcard,
            isSlowBlink: meta.isSlowBlink || pendingCue.isSlowBlink,
            isSmug: meta.isSmug || pendingCue.isSmug,
          }
        : meta;
      const inlineQ = line.match(/[\u201c"]([^\u201d"]+)[\u201d"]/);
      if (inlineQ?.[1]) {
        parsedScript.push({
          speaker: pendingCue.speaker || "lakshay",
          text: inlineQ[1].trim(),
          sticker: pendingCue.sticker || "",
          emotion: pendingCue.emotion || "",
          activeTerminal: pendingCue.activeTerminal || "",
          camera: pendingCue.camera || "",
          action: pendingCue.action || "",
          silent: Boolean(pendingCue.isEndcard),
          isSlowBlink: Boolean(pendingCue.isSlowBlink),
          isSmug: Boolean(pendingCue.isSmug),
        });
        pendingCue = null;
      }
      continue;
    }
    for (const s of line.split(/(?<=[.!?])\s+/).filter(Boolean)) {
      parsedScript.push({ speaker: pendingCue?.speaker || null, text: s.trim() });
    }
    pendingCue = null;
  }
  return { globalStickers, parsedScript };
}

export async function planAiVideoOffline({
  ollamaModel = "llama3.2:3b",
  castMode = "both",
  audioMode = "tts",
  transcript,
  targetDurationSec = 25,
  language = "english",
  storyPrompt = "",
}) {
  const totalDur =
    audioMode === "voiceover" && transcript?.audio_duration_secs > 1
      ? Number(transcript.audio_duration_secs.toFixed(2))
      : Number(targetDurationSec || 25);

  let aiPlan = null;
  let provider = "local-rules";
  const ollama = await checkOllamaStatus(ollamaModel);
  if (ollama.running) {
    try {
      const prompt = `Direct a ${totalDur}s vertical 9:16 animated skit in Low-Poly 3D Studio style (${language}).
Cast allowed: ${castMode}. Idea: "${storyPrompt || "Running multiple AI agents until a deadpan punchline."}".
${transcript?.text ? `Transcript: "${transcript.text.slice(0, 700)}"` : ""}
Return ONLY JSON:
{
  "title": "short title",
  "narrationScript": "spoken lines combined",
  "hook": { "kicker": "TAG", "pre": "HOOK START", "key": "KEYWORD", "durationSec": 2.0 },
  "beats": [
    { "durationSec": 2.5, "speaker": "lakshay", "lakshayPose": "lakshay-frustrated", "claudePose": "claude-deadpan", "camera": "two-shot", "keywordSticker": "KEYWORD", "caption": "2-4 words", "highlightWord": "words" }
  ]
}`;
      const res = await generateJsonWithOllama(ollamaModel, prompt);
      if (Array.isArray(res?.beats) && res.beats.length) {
        aiPlan = res;
        provider = `ollama:${ollamaModel}`;
      }
    } catch {
      aiPlan = null;
    }
  }

  const rawText = (transcript?.text || storyPrompt || "Lakshay: i run six AI agents at once.\nClaude: six employees. zero of them can tap your shoulder.\nAnnouncement: PM has a question for you.\nLakshay: now they call me.\nClaude: finally, management material.")
    .trim();

  const { globalStickers, parsedScript } = parseAiScriptMeta({ rawText, castMode });

  const beatCount = parsedScript.length >= 2 && !aiPlan?.beats?.length
    ? Math.min(24, parsedScript.length)
    : Math.max(4, Math.min(12, Math.round(totalDur / 2.6)));
  const beatDur = Number((totalDur / beatCount).toFixed(2));

  const beats = [];
  let globalStickerCursor = 0;
  for (let i = 0; i < beatCount; i++) {
    const aiB = aiPlan?.beats?.[i];
    const parsed = parsedScript[i];
    const defaultSpeaker =
      castMode === "lakshay"
        ? "lakshay"
        : castMode === "claude"
          ? "claude"
          : i % 3 === 2
            ? "claude"
            : "lakshay";
    let speaker = parsed?.speaker || (castMode === "both" ? aiB?.speaker || defaultSpeaker : castMode);
    if (castMode !== "both" && speaker !== "announcement") speaker = castMode;

    const spokenLine = String(aiB?.spokenLine || parsed?.text || "watch how this works.").trim();
    const isEndcard = Boolean(parsed?.silent) || (i === beatCount - 1 && /comment\s+\w+|follow\s+@/i.test(spokenLine));
    const emotion =
      aiB?.emotion ||
      parsed?.emotion ||
      (speaker === "claude"
        ? "deadpan"
        : speaker === "announcement"
          ? "neutral"
          : /miss|problem|frustrat|overwhelm|error|stuck|fail/i.test(spokenLine)
            ? "frustrated"
            : i >= beatCount - 2
              ? "relaxed"
              : "normal");

    const lakshayPose =
      aiB?.lakshayPose ||
      (emotion === "frustrated"
        ? "lakshay-frustrated"
        : emotion === "defeated"
          ? "lakshay-defeated"
          : emotion === "surprised"
            ? "lakshay-surprised"
            : i === 0
              ? "lakshay-3q"
              : "lakshay-normal");
    const claudePose =
      aiB?.claudePose ||
      (parsed?.isSlowBlink
        ? "claude-blink"
        : parsed?.isSmug
          ? "claude-smug"
          : i % 4 === 2
            ? "claude-brow"
            : "claude-deadpan");

    const action =
      aiB?.action ||
      parsed?.action ||
      (isEndcard
        ? "sitting"
        : parsed?.camera === "lakshay-closeup" || parsed?.camera === "claude-closeup"
          ? "sitting"
          : /walk|pace/i.test(spokenLine)
            ? "walking"
            : /built a hook|typing|code|laptop|script/i.test(spokenLine)
              ? "typing"
              : speaker === "announcement" && i % 2 === 1
                ? "walking"
                : "sitting");

    const camera =
      aiB?.camera ||
      parsed?.camera ||
      (isEndcard
        ? "desk-shot"
        : action === "walking"
          ? "walking-wide"
          : action === "typing"
            ? "over-laptop"
            : speaker === "claude"
              ? "claude-closeup"
              : speaker === "lakshay" && i > 0 && i % 2 === 1
                ? "lakshay-closeup"
                : "desk-shot");

    let keywordSticker = aiB?.keywordSticker || parsed?.sticker || "";
    if (!keywordSticker && !isEndcard && globalStickers.length) {
      if (i === 0) keywordSticker = globalStickers[0];
      else if (/hook/i.test(spokenLine) && globalStickers.some((s) => /^hook$/i.test(s))) {
        keywordSticker = globalStickers.find((s) => /^hook$/i.test(s)) || "";
      }
    }
    if (isEndcard && !keywordSticker && globalStickers.length) {
      keywordSticker = globalStickers[globalStickers.length - 1];
    }

    const activeTerminal =
      parsed?.activeTerminal ||
      (/\bPM\b/.test(spokenLine)
        ? "PM"
        : /\bQA\b/.test(spokenLine)
          ? "QA"
          : /six AI agents|terminals/i.test(spokenLine)
            ? "ALL"
            : "");

    const wordEstimate = Math.max(1.4, Math.min(4.8, spokenLine.split(/\s+/).length * 0.36 + 0.35));

    beats.push({
      durationSec: Number((aiB?.durationSec || (isEndcard ? 2.2 : wordEstimate || beatDur)).toFixed(2)),
      speaker,
      emotion,
      action,
      spokenLine,
      silent: isEndcard,
      isEndcard,
      pauseAfterSec: Number(aiB?.pauseAfterSec || (speaker === "claude" ? 0.34 : 0.18)),
      lakshayPose,
      claudePose,
      camera,
      activeTerminal,
      props: Array.isArray(aiB?.props) && aiB.props.length ? aiB.props : ["laptop", "chair", "terminals", "desk-terminal", "mug", "lamp"],
      keywordSticker: String(keywordSticker || "").slice(0, 24),
      caption: spokenLine,
      highlightWord: aiB?.highlightWord || "",
    });
  }

  return {
    provider,
    plan: {
      title: aiPlan?.title || (storyPrompt ? storyPrompt.split(/\n/)[0].replace(/^reel script:\s*/i, "").slice(0, 42) : "AI Studio Skit"),
      narrationScript: aiPlan?.narrationScript || beats.filter((b) => !b.silent).map((b) => b.spokenLine).join(" "),
      hook: aiPlan?.hook || {
        kicker: "",
        pre: "",
        key: globalStickers[0] || "",
        durationSec: 0,
      },
      beats,
      sfxCues: [
        { timeSec: 0.4, sound: "pop-bubble-alert.wav" },
        { timeSec: Number((totalDur * 0.45).toFixed(2)), sound: "click-select.wav" },
      ],
      coverHint: {
        timeSec: 0.6,
        headline: globalStickers[0] || "AI STUDIO SKIT",
        highlightWord: globalStickers[0] || "SKIT",
      },
    },
  };
}

export async function planPaperCutOffline({
  ollamaModel = "llama3.2:3b",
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
  const totalDur =
    audioMode === "voiceover" && transcript?.audio_duration_secs > 1
      ? Number(transcript.audio_duration_secs.toFixed(2))
      : Number(targetDurationSec || 30);

  let aiPlan = null;
  let provider = "local-rules";
  const ollama = await checkOllamaStatus(ollamaModel);
  if (ollama.running) {
    try {
      const prompt = `Plan a ${totalDur}s 9:16 vertical Paper-Cutout Scrapbook Story reel (${language}).
Story idea: "${storyPrompt || "A candid story told with paper cutouts, typewriter notes, and kinetic text."}".
Optional visuals count: ${visuals.length}.
Return ONLY JSON:
{
  "title": "short title",
  "beats": [
    {
      "durationSec": 3.5,
      "scene": "clipboard-note | sunburst-swirl | paper-grid-stamp | crumpled-kraft | arch-checkerboard | clothesline-frame",
      "spokenLine": "spoken line",
      "kicker": "SHORT TAG",
      "headline": "2-5 WORD HEADLINE",
      "highlightWord": "WORD",
      "subline": "optional short typed line",
      "statNumber": "",
      "textStyle": "typewriter | marker-highlight | stamp-box | bold-outline | ransom-cutout"
    }
  ]
}`;
      const res = await generateJsonWithOllama(ollamaModel, prompt);
      if (Array.isArray(res?.beats) && res.beats.length) {
        aiPlan = res;
        provider = `ollama:${ollamaModel}`;
      }
    } catch {
      aiPlan = null;
    }
  }

  const defaultScript =
    "Yes, I filmed this four times, and yes, I'm still overthinking my voice. Zero niche, just vibes and a full camera roll. I don't post to go viral — I just want to stop hoarding unseen clips in my gallery. A place to document what I'm building and enjoying. If one post helps someone or reminds me how today felt, that's a win.";

  const rawText = String(transcript?.text || storyPrompt || defaultScript)
    .replace(/\r/g, "")
    .replace(/\[[^\]]*\]/g, " ")
    .trim();

  const rawLines = rawText.split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const segments = rawLines.length >= 3 ? rawLines : rawText.split(/\n+|(?<=[.!?])\s+/);
  const sentences = segments
    .map((s) => s.replace(/^[a-zA-Z0-9_ ]{1,16}:\s*/, "").replace(/^[\u201c"']+|[\u201d"']+$/g, "").trim())
    .filter(Boolean);

  const lines = sentences.length ? sentences.slice(0, 10) : [defaultScript];
  const sceneCycle =
    paperLayout === "tech-grid"
      ? ["paper-grid-stamp", "clipboard-note", "crumpled-kraft", "clothesline-frame"]
      : paperLayout === "kraft-poster"
        ? ["crumpled-kraft", "paper-grid-stamp", "clipboard-note", "arch-checkerboard"]
        : [
            "clipboard-note",
            "paper-grid-stamp",
            "crumpled-kraft",
            "sunburst-swirl",
            "clothesline-frame",
            "arch-checkerboard",
          ];
  const textCycle = ["marker-highlight", "bold-outline", "stamp-box", "typewriter", "ransom-cutout", "bold-outline"];
  const isPastel = paperTheme === "pastel-scrapbook";
  const propSets = isPastel
    ? [
        ["megaphone", "bow", "star"],
        ["megaphone", "camera", "star"],
        ["paperclip", "camera", "bow"],
        ["megaphone", "star"],
      ]
    : [
        ["paperclip", "star"],
        ["megaphone", "paperclip"],
        ["camera", "paperclip"],
        ["megaphone", "star"],
      ];

  const detectHeroSticker = (line) => {
    const l = String(line || "").toLowerCase();
    if (/\b(pm|qa)\b.*\b(question|permission)\b|\b(question for you|needs your permission|calls? me|speaks up|out loud|notify)\b/.test(l)) return "notification";
    if (/\b(hook|trigger|webhook|notify\.sh|automat)\b/.test(l)) return "hook";
    if (/\b(terminal|terminals|cli|console|monitor|screen)\b/.test(l)) return "terminal";
    if (/\b(agent|agents|employee|employees|bot|bots|lead|frontend|backend|designer)\b/.test(l)) return "agents";
    if (/\b(laptop|computer|pc|mac|keyboard|coding|code)\b/.test(l)) return "laptop";
    if (/\b(doc|docs|setup|guide|comment|document|gallery)\b/.test(l)) return "doc";
    if (/\b(camera|filmed|photo|clip|vlog)\b/.test(l)) return "camera";
    return "";
  };

  let visualCursor = 0;
  const beats = [];
  const count = aiPlan?.beats?.length ? Math.min(10, aiPlan.beats.length) : lines.length;

  const STOP_TAIL = new Set(["AT", "ON", "MY", "TO", "OF", "FOR", "IN", "THE", "AND", "OR", "A", "AN", "WITH", "BY"]);

  for (let i = 0; i < count; i++) {
    const aiB = aiPlan?.beats?.[i];
    const spokenLine = String(aiB?.spokenLine || lines[i] || "").trim();
    const words = spokenLine.replace(/[^a-zA-Z0-9,.'’ -]/g, "").split(/\s+/).filter(Boolean);
    const numMatch = spokenLine.match(/\b\d[\d,]*\b/);
    const isFirst = i === 0;
    const isLast = i === count - 1 && count > 1;
    const heroSticker = String(aiB?.heroSticker || detectHeroSticker(spokenLine));

    let scene = aiB?.scene;
    if (!scene) {
      if (isFirst) scene = sceneCycle[0];
      else if (isLast) scene = sceneCycle[sceneCycle.length - 1];
      else if (numMatch) scene = "paper-grid-stamp";
      else scene = sceneCycle[i % sceneCycle.length];
    }

    // Extract punchy 2-5 word visual headline from spokenLine (preserving numbers & "I", trimming dangling stopwords)
    const rawHeadWords = words.slice(0, Math.min(5, words.length)).map((w) => w.replace(/[,.;:]+$/, "").toUpperCase()).filter(Boolean);
    while (rawHeadWords.length > 2 && STOP_TAIL.has(rawHeadWords[rawHeadWords.length - 1])) {
      rawHeadWords.pop();
    }
    const hlSlice = rawHeadWords.slice(0, 4).join(" ");
    const headline = String(aiB?.headline || (isLast && /comment\s+hook/i.test(spokenLine) ? "COMMENT HOOK" : hlSlice || "JUST VIBES")).slice(0, 38);
    const hlParts = headline.split(/\s+/).filter(Boolean);
    const highlightWord = String(aiB?.highlightWord || hlParts[hlParts.length - 1] || "").slice(0, 18);

    // Optional uploaded photos/clips placement
    let mediaIds = [];
    let mediaLayout = "none";
    if (visuals.length > 0 && (i === 1 || i === 3 || (visuals.length >= 4 && i === 2))) {
      if (visuals.length >= 4 && scene === "sunburst-swirl") {
        mediaIds = visuals.slice(0, 4).map((v) => v.id);
        mediaLayout = "grid-2x2";
      } else {
        const picked = visuals[visualCursor % visuals.length];
        visualCursor++;
        mediaIds = [picked.id];
        mediaLayout = scene === "clothesline-frame" ? "clothesline" : "single-polaroid";
      }
    }

    const estDur = Math.max(2.0, Math.min(6.0, Number((words.length * 0.38 + 0.5).toFixed(2))));

    let subline = "";
    if (aiB?.subline) {
      subline = String(aiB.subline);
    } else if (words.length > 6) {
      const rest = words.slice(Math.min(4, words.length - 1), 12);
      if (rest.length >= 2) subline = `> ${rest.join(" ")}${words.length > 12 ? "..." : ""}`;
    }

    const defaultKicker =
      heroSticker === "agents"
        ? "6 AGENTS"
        : heroSticker === "hook"
          ? "HOOK.SH"
          : heroSticker === "notification"
            ? "ALERT"
            : heroSticker === "doc"
              ? "SETUP DOC"
              : isFirst
                ? "PART 01"
                : isLast
                  ? "GET THE DOC"
                  : "";

    beats.push({
      durationSec: Number(aiB?.durationSec || estDur),
      scene,
      spokenLine,
      kicker: String(aiB?.kicker || defaultKicker),
      headline,
      highlightWord,
      subline,
      statNumber: String(aiB?.statNumber || (numMatch && numMatch[0].length >= 2 ? numMatch[0] : "")),
      textStyle: String(aiB?.textStyle || (isLast ? "bold-outline" : textCycle[i % textCycle.length])),
      heroSticker,
      props: Array.isArray(aiB?.props) && aiB.props.length ? aiB.props : propSets[i % propSets.length],
      mediaIds,
      mediaLayout,
      characterSticker:
        characterMode === "lakshay" && (isFirst || isLast)
          ? isFirst
            ? "lakshay-3q"
            : "lakshay-normal"
          : "none",
    });
  }

  return {
    provider,
    plan: {
      title: aiPlan?.title || (storyPrompt ? storyPrompt.slice(0, 42) : "Paper-Cutout Story"),
      narrationScript: beats.map((b) => b.spokenLine).join(" "),
      beats,
      sfxCues: [
        { timeSec: 0.35, sound: "pop-bubble-alert.wav" },
        { timeSec: Number((totalDur * 0.35).toFixed(2)), sound: "click-select.wav" },
        { timeSec: Number((totalDur * 0.7).toFixed(2)), sound: "whoosh-air.wav" },
      ],
      coverHint: {
        timeSec: 0.8,
        headline: beats[0]?.headline || "PAPER CUTOUT",
        highlightWord: beats[0]?.highlightWord || "CUTOUT",
      },
    },
  };
}

function buildFallbackScript({ idea, format, audioMode, castMode, slideCount }) {
  const cpLines = [];
  const rawList = String(idea || "").replace(/\r/g, "").split(/\n+|(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
  const sentences = rawList.length >= 2 ? rawList : [String(idea || "Here is how I built this workflow in one clean setup.").trim()];

  if (format === "ai-video") {
    cpLines.push("[Lakshay at desk, screen split into terminals, sticker IDEA]");
    sentences.forEach((s, i) => {
      if (i > 0 && i % 2 === 0 && (castMode === "both" || castMode === "claude")) {
        cpLines.push("[Claude, deadpan, close-up]");
        cpLines.push(`Claude: ${s}`);
      } else {
        cpLines.push(`Me: ${s}`);
      }
    });
    cpLines.push(`[End card, caption only]\n"Comment SETUP for the full breakdown."`);
  } else if (format === "carousel") {
    for (let i = 0; i < Math.max(2, Number(slideCount) || 4); i++) {
      const txt = sentences[i % sentences.length];
      cpLines.push(`Slide ${i + 1}${i === 0 ? " (Hook)" : ""}: ${txt}`);
    }
  } else if (audioMode === "hybrid") {
    sentences.forEach((s, i) => {
      cpLines.push(`${i % 2 === 0 ? "Me" : "Narrator"}: ${s}`);
    });
  } else {
    sentences.forEach((s) => cpLines.push(s));
  }

  return {
    provider: "local-rules",
    title: sentences[0].slice(0, 40),
    script: cpLines.join("\n"),
    notes: "Formatted locally for this tab & voice mode (add a Gemini API key in Settings for richer AI rewrites).",
  };
}

export async function generateStructuredScriptOffline({
  ollamaModel = "llama3.2:3b",
  idea = "",
  format = "reel",
  audioMode = "tts",
  castMode = "both",
  language = "english",
  targetDurationSec = 25,
  slideCount = 4,
}) {
  const ollama = await checkOllamaStatus(ollamaModel);
  if (ollama.running) {
    try {
      const prompt = `Format this idea for a "${format}" piece (${language}, ${targetDurationSec}s, audioMode: ${audioMode}).
Idea: "${idea}"
${audioMode === "hybrid" ? 'Prefix each spoken line with "Me: ", "Narrator: ", or "Claude: ".' : "Write clean single-speaker beats, 1 line per beat."}
${format === "paper-cut" ? "No 3D room/desk/camera directions." : ""}
Return JSON: { "title": "short title", "script": "formatted script with newlines", "notes": "1 sentence note" }`;
      const res = await generateJsonWithOllama(ollamaModel, prompt);
      if (res?.script) {
        return {
          provider: `ollama:${ollamaModel}`,
          title: String(res.title || "").trim(),
          script: String(res.script || "").trim(),
          notes: String(res.notes || "Formatted with local Ollama AI.").trim(),
        };
      }
    } catch {
      // fall through
    }
  }
  return buildFallbackScript({ idea, format, audioMode, castMode, slideCount });
}
