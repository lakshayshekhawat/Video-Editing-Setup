import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import {
  HERK_KIT_ROOT,
  HYPERFRAMES_MJS,
  PYTHON_HELPERS_DIR,
  VOICE_CLONES_DIR,
  VOICE_CLONE_PY,
  VOICE_CLONE_PYTHON,
  sanitizeSlug,
} from "./paths.mjs";
import { applyPronunciations } from "./pronunciation.mjs";

const HELPER_PY = path.join(PYTHON_HELPERS_DIR, "media_helper.py");

export function runProcess(cmd, args, { cwd, timeoutMs = 600_000, onLine } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd,
      shell: false,
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    let timer = null;
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`${cmd} timed out after ${Math.round(timeoutMs / 1000)}s`));
      }, timeoutMs);
    }
    child.stdout.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      stdout += text;
      if (onLine) {
        for (const line of text.split(/\r?\n/)) {
          if (line.trim()) onLine(line.trim());
        }
      }
    });
    child.stderr.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      stderr += text;
      if (onLine) {
        for (const line of text.split(/\r?\n/)) {
          if (line.trim()) onLine(line.trim());
        }
      }
    });
    child.on("error", (err) => {
      if (timer) clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      if (code === 0) {
        resolve({ stdout, stderr, code });
      } else {
        const tail = (stderr || stdout).trim().split(/\r?\n/).slice(-8).join("\n");
        reject(new Error(`${cmd} exited with code ${code}: ${tail}`));
      }
    });
  });
}

export function checkTooling() {
  const has = (bin, args = ["--version"]) => {
    const r = spawnSync(bin, args, { encoding: "utf8", windowsHide: true, timeout: 5000 });
    return r.status === 0;
  };
  const pyCheck = spawnSync(
    "python",
    [
      "-c",
      "import importlib.util, json; print(json.dumps({m: importlib.util.find_spec(m) is not None for m in ['faster_whisper','scenedetect','cv2','PIL','numpy']}))",
    ],
    { encoding: "utf8", windowsHide: true, timeout: 8000 },
  );
  let pyPkgs = {};
  try {
    pyPkgs = JSON.parse((pyCheck.stdout || "{}").trim());
  } catch {
    pyPkgs = {};
  }
  return {
    node: process.version,
    ffmpeg: has("ffmpeg", ["-version"]),
    ffprobe: has("ffprobe", ["-version"]),
    python: pyCheck.status === 0,
    fasterWhisper: Boolean(pyPkgs.faster_whisper),
    sceneDetect: Boolean(pyPkgs.scenedetect),
    openCv: Boolean(pyPkgs.cv2),
    pillow: Boolean(pyPkgs.PIL),
  };
}

export async function probeMedia(filePath) {
  const { stdout } = await runProcess("ffprobe", [
    "-v",
    "error",
    "-show_format",
    "-show_streams",
    "-of",
    "json",
    filePath,
  ]);
  const info = JSON.parse(stdout);
  const streams = info.streams || [];
  const v = streams.find((s) => s.codec_type === "video");
  const a = streams.find((s) => s.codec_type === "audio");
  const ext = path.extname(filePath).toLowerCase();
  const isImage = [".jpg", ".jpeg", ".png", ".webp", ".bmp"].includes(ext) ||
    (v && (!info.format?.duration || Number(info.format.duration) === 0) && v.codec_name !== "h264");

  let fps = 30;
  if (v?.r_frame_rate && v.r_frame_rate.includes("/")) {
    const [num, den] = v.r_frame_rate.split("/").map(Number);
    if (den > 0 && num > 0) fps = Math.round((num / den) * 100) / 100;
  }

  return {
    duration: isImage ? 0 : Number(info.format?.duration || v?.duration || a?.duration || 0),
    width: v ? Number(v.width || 0) : 0,
    height: v ? Number(v.height || 0) : 0,
    fps,
    hasVideo: Boolean(v) && !isImage,
    hasAudio: Boolean(a),
    isImage,
  };
}

export async function createThumbnail(inputPath, outJpgPath, isImage = false) {
  fs.mkdirSync(path.dirname(outJpgPath), { recursive: true });
  const args = isImage
    ? ["-y", "-i", inputPath, "-vf", "scale=360:-2", "-q:v", "4", outJpgPath]
    : ["-y", "-ss", "0.3", "-i", inputPath, "-frames:v", "1", "-vf", "scale=360:-2", "-q:v", "4", outJpgPath];
  try {
    await runProcess("ffmpeg", args, { timeoutMs: 30_000 });
  } catch {
    // Fallback to frame 0 if video is shorter than 0.3s
    await runProcess(
      "ffmpeg",
      ["-y", "-i", inputPath, "-frames:v", "1", "-vf", "scale=360:-2", "-q:v", "4", outJpgPath],
      { timeoutMs: 30_000 },
    );
  }
  return outJpgPath;
}

export async function extractAudioWav16k(inputPath, outWavPath) {
  fs.mkdirSync(path.dirname(outWavPath), { recursive: true });
  await runProcess("ffmpeg", [
    "-y",
    "-i",
    inputPath,
    "-vn",
    "-ac",
    "1",
    "-ar",
    "16000",
    "-c:a",
    "pcm_s16le",
    outWavPath,
  ]);
  return outWavPath;
}

export async function normalizeAudio48k(inputPath, outWavPath, { trimSilences = false } = {}) {
  fs.mkdirSync(path.dirname(outWavPath), { recursive: true });
  const args = ["-y", "-i", inputPath, "-vn", "-ac", "2", "-ar", "48000"];
  if (trimSilences) {
    // Gentle pause tightening for voiceovers: trim silences > 0.45s down to ~0.18s
    args.push(
      "-af",
      "silenceremove=start_periods=1:start_duration=0.05:start_threshold=-38dB:stop_periods=-1:stop_duration=0.45:stop_threshold=-38dB,apad=pad_dur=0.1",
    );
  }
  args.push("-c:a", "pcm_s16le", outWavPath);
  await runProcess("ffmpeg", args);
  return outWavPath;
}

export async function polishAudioFile(
  inputPath,
  outWavPath,
  { speed = 1.0, studioPunch = true, trimStartSec = 0, trimEndSec = 0, trimMidSilences = true } = {},
) {
  const info = await probeMedia(inputPath);
  const origDur = Math.max(0.5, Number(info.duration) || 1);
  const ss = Math.max(0, Math.min(origDur - 0.5, Number(trimStartSec) || 0));
  const cutEnd = Math.max(0, Math.min(origDur - ss - 0.4, Number(trimEndSec) || 0));
  const keepDur = Math.max(0.35, origDur - ss - cutEnd);

  const spd = Math.max(0.85, Math.min(1.3, Number(speed) || 1.0));
  const afParts = [];
  if (studioPunch) {
    afParts.push(
      "highpass=f=85",
      "equalizer=f=3100:t=q:w=1.2:g=3.0",
      "acompressor=threshold=-20dB:ratio=3.2:attack=8:release=140:makeup=2",
    );
  }
  if (trimMidSilences) {
    afParts.push(
      "silenceremove=start_periods=1:start_duration=0.04:start_threshold=-42dB:stop_periods=-1:stop_duration=0.38:stop_threshold=-42dB:stop_silence=0.14",
    );
  }
  if (Math.abs(spd - 1.0) > 0.01) {
    afParts.push(`atempo=${spd.toFixed(3)}`);
  }
  if (studioPunch) {
    afParts.push("loudnorm=I=-15:TP=-1.2:LRA=10");
  }

  const tmpWav = `${outWavPath}.polish.tmp.wav`;
  const args = ["-y"];
  if (ss > 0.01) args.push("-ss", ss.toFixed(2));
  args.push("-i", inputPath);
  if (cutEnd > 0.01 || ss > 0.01) args.push("-t", keepDur.toFixed(2));
  args.push("-vn", "-ac", "1", "-ar", "48000");
  if (afParts.length) args.push("-af", afParts.join(","));
  args.push("-c:a", "pcm_s16le", tmpWav);

  await runProcess("ffmpeg", args, { timeoutMs: 60_000 });
  fs.mkdirSync(path.dirname(outWavPath), { recursive: true });
  fs.renameSync(tmpWav, outWavPath);
  const nextInfo = await probeMedia(outWavPath);
  return { path: outWavPath, duration: nextInfo.duration };
}

export async function transcribeAudioLocal(audioPath, language = "english") {
  const wav16 = audioPath.endsWith("_16k.wav")
    ? audioPath
    : path.join(path.dirname(audioPath), `${path.basename(audioPath, path.extname(audioPath))}_16k.wav`);
  if (!fs.existsSync(wav16)) {
    await extractAudioWav16k(audioPath, wav16);
  }
  const { stdout } = await runProcess("python", [HELPER_PY, "transcribe", wav16, language], {
    timeoutMs: 300_000,
  });
  return JSON.parse(stdout.trim());
}

export async function analyzeVideoLocal(videoPath, outDir) {
  const { stdout } = await runProcess("python", [HELPER_PY, "analyze_video", videoPath, outDir], {
    timeoutMs: 240_000,
  });
  return JSON.parse(stdout.trim());
}

export async function analyzeImageLocal(imagePath) {
  const { stdout } = await runProcess("python", [HELPER_PY, "analyze_image", imagePath], {
    timeoutMs: 60_000,
  });
  return JSON.parse(stdout.trim());
}

export async function detectMusicBeatsLocal(audioPath, tempDir) {
  const wav16 = path.join(tempDir, `${path.basename(audioPath, path.extname(audioPath))}_beats16k.wav`);
  await extractAudioWav16k(audioPath, wav16);
  const { stdout } = await runProcess("python", [HELPER_PY, "detect_beats", wav16], {
    timeoutMs: 120_000,
  });
  return JSON.parse(stdout.trim());
}

/**
 * Generates an offline spoken WAV file: tries HyperFrames local Kokoro TTS,
 * falls back to Windows System.Speech, and finally to silent fallback WAV if restricted.
 */
export async function synthesizeLocalTts(text, outWavPath, fallbackSec = 10) {
  fs.mkdirSync(path.dirname(outWavPath), { recursive: true });
  const cleanText = normalizeTextForTts(text) || "Here is your reel.";

  // 1. Try HyperFrames local Kokoro TTS
  try {
    await runProcess("node", [HYPERFRAMES_MJS, "tts", cleanText, "-o", outWavPath], {
      cwd: HERK_KIT_ROOT,
      timeoutMs: 90_000,
    });
    if (fs.existsSync(outWavPath) && fs.statSync(outWavPath).size > 1000) {
      return { path: outWavPath, fallbackSilent: false };
    }
  } catch {
    // try Windows SAPI fallback
  }

  // 2. Try Windows System.Speech
  const textFile = `${outWavPath}.txt`;
  try {
    fs.writeFileSync(textFile, cleanText, "utf8");
    const psScript = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.Rate = 1
$s.SetOutputToWaveFile('${outWavPath.replace(/'/g, "''")}')
$txt = Get-Content -Raw -Encoding UTF8 '${textFile.replace(/'/g, "''")}'
$s.Speak($txt)
$s.Dispose()
`;
    await runProcess("powershell", ["-NoProfile", "-NonInteractive", "-Command", psScript], {
      timeoutMs: 45_000,
    });
    if (fs.existsSync(outWavPath) && fs.statSync(outWavPath).size > 1000) {
      return { path: outWavPath, fallbackSilent: false };
    }
  } catch {
    // fall through to silent track
  } finally {
    try {
      if (fs.existsSync(textFile)) fs.unlinkSync(textFile);
    } catch {
      // ignore
    }
  }

  // 3. Safe silent WAV fallback so pipeline never crashes
  await runProcess("ffmpeg", [
    "-y",
    "-f",
    "lavfi",
    "-i",
    "anullsrc=r=48000:cl=stereo",
    "-t",
    String(Math.max(3, Number(fallbackSec) || 10)),
    "-c:a",
    "pcm_s16le",
    outWavPath,
  ]);
  return { path: outWavPath, fallbackSilent: true };
}

// Spoken text only: the owner's "say it like this" list, then built-in rules for code-style words.
function normalizeTextForTts(text) {
  return applyPronunciations(String(text || "")).trim();
}

export const AVAILABLE_TTS_VOICES = [
  { id: "am_michael", label: "Michael — US Male (Warm Conversational)", gender: "male", accent: "US" },
  { id: "am_adam", label: "Adam — US Male (Crisp & Deep)", gender: "male", accent: "US" },
  { id: "bm_george", label: "George — UK Male (Calm & Dry)", gender: "male", accent: "UK" },
  { id: "af_heart", label: "Heart — US Female (Expressive)", gender: "female", accent: "US" },
  { id: "af_nova", label: "Nova — US Female (Clear & Bright)", gender: "female", accent: "US" },
  { id: "af_sky", label: "Sky — US Female (Light Casual)", gender: "female", accent: "US" },
  { id: "bf_emma", label: "Emma — UK Female (Clean Narrator)", gender: "female", accent: "UK" },
  { id: "bf_isabella", label: "Isabella — UK Female (Soft & Calm)", gender: "female", accent: "UK" },
];

function voiceProfileForSpeaker(speaker = "lakshay", emotion = "", voiceId = "") {
  const explicit = AVAILABLE_TTS_VOICES.find((v) => v.id === voiceId);
  if (explicit) {
    return {
      kokoroVoice: explicit.id,
      speed: 1.02,
      ffmpegFilter: "highpass=f=95",
      sapiRate: 0,
      sapiGender: explicit.gender === "male" ? "Male" : "Female",
    };
  }
  const s = String(speaker || "lakshay").toLowerCase();
  const em = String(emotion || "").toLowerCase();
  if (s === "claude") {
    return {
      kokoroVoice: "bm_george",
      speed: 0.88,
      ffmpegFilter: "asetrate=48000*0.93,aresample=48000,atempo=1.02,highpass=f=100,acompressor=threshold=-20dB:ratio=6:attack=5:release=120",
      sapiRate: -2,
      sapiGender: "Male",
    };
  }
  if (s === "announcement" || s === "system") {
    return {
      kokoroVoice: "af_nova",
      speed: 1.0,
      ffmpegFilter: "highpass=f=180,lowpass=f=6500",
      sapiRate: 0,
      sapiGender: "Female",
    };
  }
  // Lakshay: brighter, younger conversational male; slightly faster when frustrated, calmer on relaxed/fix beats
  const speed = /frustrat|overwhelm|problem/.test(em) ? 1.08 : /calm|relax|smile/.test(em) ? 0.99 : 1.04;
  return {
    kokoroVoice: "am_michael",
    speed,
    ffmpegFilter: "asetrate=48000*1.08,aresample=48000,atempo=0.95,highpass=f=110,equalizer=f=2200:t=q:w=1.2:g=2.5",
    sapiRate: 1,
    sapiGender: "Male",
  };
}

export function isVoiceCloneReady() {
  return fs.existsSync(VOICE_CLONE_PYTHON) && fs.existsSync(VOICE_CLONE_PY);
}

// Cloned voices are used as recorded: no character pitch/EQ, just a gentle rumble cut and level.
const CLONE_OUTPUT_FILTER = "highpass=f=70,loudnorm=I=-15:TP=-1.2:LRA=10";

export function isCloneVoiceId(voiceId) {
  return String(voiceId || "").startsWith("clone:");
}

// Chatterbox drifts and clips words on long inputs, so speak a long script one sentence group at a time.
export function splitForClone(text, maxChars = 220) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const sentences = clean.match(/[^.!?…]+[.!?…]+["')\]]*|[^.!?…]+$/g) || [clean];
  const chunks = [];
  let cur = "";
  for (const raw of sentences) {
    const sent = raw.trim();
    if (!sent) continue;
    if (sent.length > maxChars) {
      if (cur) { chunks.push(cur); cur = ""; }
      let rest = sent;
      while (rest.length > maxChars) {
        let cut = rest.lastIndexOf(",", maxChars);
        if (cut < maxChars * 0.4) cut = rest.lastIndexOf(" ", maxChars);
        if (cut < 1) cut = maxChars;
        chunks.push(rest.slice(0, cut + 1).trim());
        rest = rest.slice(cut + 1).trim();
      }
      if (rest) cur = rest;
      continue;
    }
    if (cur && (cur.length + 1 + sent.length) > maxChars) {
      chunks.push(cur);
      cur = sent;
    } else {
      cur = cur ? `${cur} ${sent}` : sent;
    }
  }
  if (cur) chunks.push(cur);
  return chunks;
}

// Runs the clone engine once for many lines (model loads once). Returns the raw WAV paths in order.
async function runCloneBatch(jobs, workDir, { timeoutMs = 900_000, log = () => {} } = {}) {
  fs.mkdirSync(workDir, { recursive: true });
  const batchJson = path.join(workDir, `_clone_batch_${Date.now().toString(36)}.json`);
  fs.writeFileSync(batchJson, JSON.stringify(jobs), "utf8");
  try {
    await runProcess(VOICE_CLONE_PYTHON, [VOICE_CLONE_PY, "--batch", batchJson], { timeoutMs, onLine: (l) => log(l) });
  } finally {
    try { fs.unlinkSync(batchJson); } catch {}
  }
  return jobs.map((j) => (fs.existsSync(j.out) && fs.statSync(j.out).size > 800 ? j.out : null));
}

// Speaks text in a cloned voice. Never substitutes another voice: if cloning fails, it throws a clear error.
export async function synthesizeCloneSpeech(text, outWavPath, cloneProfile, { log = () => {} } = {}) {
  if (!cloneProfile) throw new Error("The cloned voice for this project was deleted. Pick another voice and try again.");
  if (!isVoiceCloneReady()) throw new Error("The voice cloning engine isn't installed on this PC, so the cloned voice can't be used.");
  const chunks = splitForClone(normalizeTextForTts(text));
  if (!chunks.length) return null;
  const workDir = path.join(path.dirname(outWavPath), `_clone_${path.basename(outWavPath, ".wav")}`);
  const jobs = chunks.map((t, i) => ({ ref: cloneProfile.refPath, text: t, out: path.join(workDir, `part_${i}.wav`) }));
  let outs;
  try {
    outs = await runCloneBatch(jobs, workDir, { log });
  } catch (err) {
    fs.rmSync(workDir, { recursive: true, force: true });
    throw new Error(`Cloned voice failed: ${String(err.message || err).split("\n").slice(-2).join(" ").slice(0, 300)}`);
  }
  if (outs.some((o) => !o)) {
    fs.rmSync(workDir, { recursive: true, force: true });
    throw new Error("Cloned voice failed: the engine returned no audio for part of the script.");
  }
  const listFile = path.join(workDir, "list.txt");
  fs.writeFileSync(listFile, outs.map((o) => `file '${o.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`).join("\n"), "utf8");
  try {
    await runProcess("ffmpeg", [
      "-y", "-f", "concat", "-safe", "0", "-i", listFile,
      "-ac", "2", "-ar", "48000", "-af", CLONE_OUTPUT_FILTER, "-c:a", "pcm_s16le", outWavPath,
    ], { timeoutMs: 60_000 });
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
  return outWavPath;
}

export function listVoiceClones() {
  if (!fs.existsSync(VOICE_CLONES_DIR)) return [];
  const out = [];
  for (const ent of fs.readdirSync(VOICE_CLONES_DIR, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const metaPath = path.join(VOICE_CLONES_DIR, ent.name, "meta.json");
    if (!fs.existsSync(metaPath)) continue;
    try {
      const m = JSON.parse(fs.readFileSync(metaPath, "utf8"));
      if (m.refPath && fs.existsSync(m.refPath)) {
        out.push({
          ...m,
          id: `clone:${m.slug}`,
          refUrl: `/media/voice-clones/${m.slug}/${path.basename(m.refPath)}`,
          sampleUrl: m.samplePath && fs.existsSync(m.samplePath)
            ? `/media/voice-clones/${m.slug}/${path.basename(m.samplePath)}`
            : null,
        });
      }
    } catch {
      // skip corrupt metadata
    }
  }
  return out.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
}

export function getVoiceClone(voiceId) {
  const slug = String(voiceId || "").replace(/^clone:/, "").trim();
  if (!slug) return null;
  return listVoiceClones().find((c) => c.slug === slug) || null;
}

export function getAllAvailableVoices() {
  const clones = listVoiceClones().map((c) => ({
    id: c.id,
    label: `${c.name} (your cloned voice)`,
    isClone: true,
    slug: c.slug,
  }));
  return [...clones, ...AVAILABLE_TTS_VOICES];
}

export async function createVoiceClone({ name = "My Voice Clone", inputAudioPath, log = () => {} }) {
  if (!isVoiceCloneReady()) {
    throw new Error("Local voice cloning engine (.voice-clone-venv) is not installed.");
  }
  const slug = `${sanitizeSlug(name, "my-voice")}-${Date.now().toString(36).slice(-4)}`;
  const dir = path.join(VOICE_CLONES_DIR, slug);
  fs.mkdirSync(dir, { recursive: true });

  const refPath = path.join(dir, "reference.wav");
  const samplePath = path.join(dir, "sample.wav");
  log("Preparing 10-second reference voice sample...", 20, "Preparing sample");
  // Trim dead air & normalize to clean 24kHz mono WAV (Chatterbox works cleanly with ~5-15s prompt)
  await runProcess("ffmpeg", [
    "-y", "-i", inputAudioPath, "-vn", "-ac", "1", "-ar", "24000", "-t", "15",
    "-af", "highpass=f=85,silenceremove=start_periods=1:start_duration=0.04:start_threshold=-42dB,areverse,silenceremove=start_periods=1:start_duration=0.04:start_threshold=-42dB,areverse,loudnorm=I=-16:TP=-1.5:LRA=10",
    "-c:a", "pcm_s16le", refPath,
  ], { timeoutMs: 45_000 });

  // The engine needs over 5s of speech. Looping a short clip teaches it a stutter, so ask for a longer one instead.
  const refInfo = await probeMedia(refPath);
  if ((refInfo.duration || 0) < 6) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw new Error(`The sample has only ${(refInfo.duration || 0).toFixed(1)}s of speech after trimming silence. Record 10–15 seconds of you talking and try again.`);
  }

  const testText = "Okay, quick one. I tried this for a week, and honestly? The results surprised me. Here's what happened.";
  log("Generating cloned voice preview locally (CPU takes ~20-60s; first run downloads the free model)...", 45, "Cloning voice");
  try {
    await synthesizeCloneSpeech(testText, samplePath, { refPath }, { log });
  } catch (err) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw err;
  }

  const meta = {
    slug,
    name: String(name || "My Voice Clone").trim().slice(0, 48),
    refPath,
    samplePath,
    createdAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify(meta, null, 2), "utf8");
  log("Cloned voice ready!", 100, "Completed");
  return getVoiceClone(`clone:${slug}`);
}

export function deleteVoiceClone(slug) {
  const clean = sanitizeSlug(slug, "");
  if (!clean) return false;
  const dir = path.join(VOICE_CLONES_DIR, clean);
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
    return true;
  }
  return false;
}

export async function synthesizeCharacterSpeech(text, outWavPath, { speaker = "lakshay", emotion = "", voiceId = "", fallbackSec = 2.4 } = {}) {
  fs.mkdirSync(path.dirname(outWavPath), { recursive: true });
  const cleanText = normalizeTextForTts(text);
  if (!cleanText) {
    await runProcess("ffmpeg", [
      "-y", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo",
      "-t", String(Math.max(0.5, Number(fallbackSec) || 2.0)), "-c:a", "pcm_s16le", outWavPath,
    ]);
    return { path: outWavPath, durationSec: Number(fallbackSec) || 2.0, fallbackSilent: true };
  }

  const rawWav = `${outWavPath}.raw.wav`;
  let gotAudio = false;
  const cloneProfile = String(voiceId || "").startsWith("clone:") ? getVoiceClone(voiceId) : null;

  if (isCloneVoiceId(voiceId)) {
    await synthesizeCloneSpeech(cleanText, outWavPath, cloneProfile);
    const info = await probeMedia(outWavPath);
    return { path: outWavPath, durationSec: Math.max(0.6, info.duration || fallbackSec), fallbackSilent: false };
  }

  const profile = voiceProfileForSpeaker(speaker, emotion, voiceId);
  if (!gotAudio) {
    try {
      await runProcess(
        "node",
        [HYPERFRAMES_MJS, "tts", cleanText, "-v", profile.kokoroVoice, "-s", String(profile.speed), "-o", rawWav],
        { cwd: HERK_KIT_ROOT, timeoutMs: 90_000 },
      );
      if (fs.existsSync(rawWav) && fs.statSync(rawWav).size > 800) gotAudio = true;
    } catch {
      gotAudio = false;
    }
  }

  if (!gotAudio) {
    const textFile = `${outWavPath}.txt`;
    try {
      fs.writeFileSync(textFile, cleanText, "utf8");
      const psScript = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.Rate = ${profile.sapiRate}
try { $s.SelectVoiceByHints([System.Speech.Synthesis.VoiceGender]::${profile.sapiGender}) } catch {}
$s.SetOutputToWaveFile('${rawWav.replace(/'/g, "''")}')
$txt = Get-Content -Raw -Encoding UTF8 '${textFile.replace(/'/g, "''")}'
$s.Speak($txt)
$s.Dispose()
`;
      await runProcess("powershell", ["-NoProfile", "-NonInteractive", "-Command", psScript], { timeoutMs: 45_000 });
      if (fs.existsSync(rawWav) && fs.statSync(rawWav).size > 800) gotAudio = true;
    } catch {
      gotAudio = false;
    } finally {
      try { if (fs.existsSync(textFile)) fs.unlinkSync(textFile); } catch {}
    }
  }

  if (gotAudio) {
    const af = ["aresample=48000", profile.ffmpegFilter, "silenceremove=start_periods=1:start_duration=0.01:start_threshold=-55dB"].filter(Boolean).join(",");
    await runProcess("ffmpeg", ["-y", "-i", rawWav, "-ac", "2", "-ar", "48000", "-af", af, "-c:a", "pcm_s16le", outWavPath], { timeoutMs: 45_000 });
    try { if (fs.existsSync(rawWav)) fs.unlinkSync(rawWav); } catch {}
    const info = await probeMedia(outWavPath);
    return { path: outWavPath, durationSec: Math.max(0.6, info.duration || fallbackSec), fallbackSilent: false };
  }

  await runProcess("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo",
    "-t", String(Math.max(0.8, Number(fallbackSec) || 2.0)), "-c:a", "pcm_s16le", outWavPath,
  ]);
  return { path: outWavPath, durationSec: Math.max(0.8, Number(fallbackSec) || 2.0), fallbackSilent: true };
}

export async function synthesizeDialogueTrack(segments, outWavPath, tempDir, { targetDurationSec = 0 } = {}) {
  fs.mkdirSync(tempDir, { recursive: true });
  fs.mkdirSync(path.dirname(outWavPath), { recursive: true });
  const concatParts = [];
  const timings = [];
  let cursor = 0;

  // Pre-synthesize any cloned voice lines in ONE single Python batch load so weights only load once
  const cloneBatchJobs = [];
  const preClonedRaw = new Map();
  if (isVoiceCloneReady()) {
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      const isSilentSeg = Boolean(seg.silent) || !String(seg.text || "").trim();
      if (isSilentSeg || (seg.customAudioPath && fs.existsSync(seg.customAudioPath))) continue;
      if (String(seg.voiceId || "").startsWith("clone:")) {
        const cloneProf = getVoiceClone(seg.voiceId);
        if (cloneProf) {
          const outRaw = path.join(tempDir, `_clone_raw_${i}.wav`);
          cloneBatchJobs.push({ idx: i, ref: cloneProf.refPath, text: normalizeTextForTts(seg.text), out: outRaw });
        }
      }
    }
    if (cloneBatchJobs.length) {
      let outs;
      try {
        outs = await runCloneBatch(cloneBatchJobs, tempDir);
      } catch (err) {
        throw new Error(`Cloned voice failed: ${String(err.message || err).split("\n").slice(-2).join(" ").slice(0, 300)}`);
      }
      cloneBatchJobs.forEach((j, k) => { if (outs[k]) preClonedRaw.set(j.idx, outs[k]); });
    }
  }

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const lineWav = path.join(tempDir, `_dlg_${i}.wav`);
    const isSilentSeg = Boolean(seg.silent) || !String(seg.text || "").trim();
    let res;
    if (isSilentSeg) {
      const dur = Math.max(0.8, Number(seg.fallbackSec) || 2.2);
      await runProcess("ffmpeg", [
        "-y", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo",
        "-t", String(dur), "-c:a", "pcm_s16le", lineWav,
      ]);
      res = { path: lineWav, durationSec: dur, fallbackSilent: true };
    } else if (seg.customAudioPath && fs.existsSync(seg.customAudioPath)) {
      await runProcess("ffmpeg", [
        "-y", "-i", seg.customAudioPath, "-vn", "-ac", "2", "-ar", "48000",
        "-af", "highpass=f=85,silenceremove=start_periods=1:start_duration=0.04:start_threshold=-42dB,areverse,silenceremove=start_periods=1:start_duration=0.04:start_threshold=-42dB,areverse,loudnorm=I=-16:TP=-1.5:LRA=11",
        "-c:a", "pcm_s16le", lineWav,
      ], { timeoutMs: 45_000 });
      const info = await probeMedia(lineWav);
      res = { path: lineWav, durationSec: Math.max(0.45, info.duration || seg.fallbackSec || 2.0), fallbackSilent: false };
    } else if (preClonedRaw.has(i)) {
      const rawP = preClonedRaw.get(i);
      await runProcess("ffmpeg", [
        "-y", "-i", rawP, "-vn", "-ac", "2", "-ar", "48000",
        "-af", CLONE_OUTPUT_FILTER,
        "-c:a", "pcm_s16le", lineWav,
      ], { timeoutMs: 45_000 });
      try { if (fs.existsSync(rawP)) fs.unlinkSync(rawP); } catch {}
      const info = await probeMedia(lineWav);
      res = { path: lineWav, durationSec: Math.max(0.5, info.duration || seg.fallbackSec || 2.0), fallbackSilent: false };
    } else {
      res = await synthesizeCharacterSpeech(seg.text, lineWav, {
        speaker: seg.speaker,
        emotion: seg.emotion,
        voiceId: seg.voiceId || "",
        fallbackSec: seg.fallbackSec || 2.2,
      });
    }
    const speechStart = Number(cursor.toFixed(3));
    const speechEnd = Number((cursor + res.durationSec).toFixed(3));
    concatParts.push(lineWav);
    cursor += res.durationSec;

    const pauseSec = isSilentSeg ? 0.05 : Math.max(0.12, Number(seg.pauseAfterSec) || (seg.speaker === "claude" ? 0.36 : 0.2));
    const gapWav = path.join(tempDir, `_gap_${i}.wav`);
    await runProcess("ffmpeg", [
      "-y", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo",
      "-t", String(pauseSec), "-c:a", "pcm_s16le", gapWav,
    ]);
    concatParts.push(gapWav);
    cursor += pauseSec;

    timings.push({
      speechStartSec: speechStart,
      speechEndSec: speechEnd,
      beatStartSec: speechStart,
      beatEndSec: Number(cursor.toFixed(3)),
      durationSec: Number((cursor - speechStart).toFixed(2)),
      fallbackSilent: res.fallbackSilent,
    });
  }

  const concatTxt = path.join(tempDir, "_dlg_concat.txt");
  fs.writeFileSync(
    concatTxt,
    concatParts.map((f) => `file '${f.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`).join("\n"),
    "utf8",
  );
  await runProcess("ffmpeg", ["-y", "-f", "concat", "-safe", "0", "-i", concatTxt, "-c", "copy", outWavPath]);

  for (const f of [...concatParts, concatTxt]) {
    try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch {}
  }

  let finalTotal = Number(cursor.toFixed(2));
  let finalTimings = timings;

  // Never speed-crush spoken narration or user voice recordings (no 1.4x rushing);
  // allow at most a tiny imperceptible 1.03x nudge if within ~0.8s of target.
  if (targetDurationSec > 0 && finalTotal > targetDurationSec && finalTotal <= targetDurationSec + 0.85) {
    const tempo = Math.min(1.03, finalTotal / targetDurationSec);
    if (tempo > 1.005) {
      const tempoWav = `${outWavPath}.tempo.wav`;
      await runProcess("ffmpeg", [
        "-y", "-i", outWavPath,
        "-af", `atempo=${tempo.toFixed(4)}`,
        "-c:a", "pcm_s16le", tempoWav,
      ], { timeoutMs: 60_000 });
      fs.renameSync(tempoWav, outWavPath);
      finalTotal = Number((finalTotal / tempo).toFixed(2));
      finalTimings = timings.map((t) => ({
        ...t,
        speechStartSec: Number((t.speechStartSec / tempo).toFixed(3)),
        speechEndSec: Number((t.speechEndSec / tempo).toFixed(3)),
        beatStartSec: Number((t.beatStartSec / tempo).toFixed(3)),
        beatEndSec: Number((t.beatEndSec / tempo).toFixed(3)),
        durationSec: Number((t.durationSec / tempo).toFixed(2)),
      }));
    }
  }

  return {
    path: outWavPath,
    totalDurationSec: finalTotal,
    timings: finalTimings,
    fallbackSilent: finalTimings.every((t) => t.fallbackSilent),
  };
}

/**
 * Prepares a 1080x1920 vertical segment from a video clip with optional trim and color grade.
 */
export async function prepareVideoClip({
  inputPath,
  outPath,
  startSec = 0,
  durationSec = 3,
  colorGrade = "",
  keepAudio = false,
}) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const vfParts = [
    "scale=1080:1920:force_original_aspect_ratio=increase",
    "crop=1080:1920",
    "fps=30",
  ];
  if (colorGrade) {
    vfParts.push(colorGrade);
  }
  vfParts.push("format=yuv420p");

  const args = [
    "-y",
    "-ss",
    String(Math.max(0, Number(startSec) || 0)),
    "-i",
    inputPath,
    "-t",
    String(Math.max(0.4, Number(durationSec) || 2.5)),
    "-vf",
    vfParts.join(","),
    "-c:v",
    "libx264",
    "-crf",
    "18",
    "-preset",
    "veryfast",
    "-g",
    "30",
  ];
  if (keepAudio) {
    args.push("-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2");
  } else {
    args.push("-an");
  }
  args.push(outPath);
  await runProcess("ffmpeg", args, { timeoutMs: 180_000 });
  return outPath;
}

/**
 * Prepares a graded 1080x1920 image asset for crisp GSAP Ken Burns motion inside HyperFrames.
 */
export async function preparePhotoAsset({ inputPath, outPath, colorGrade = "" }) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const vfParts = [
    "scale=1240:2204:force_original_aspect_ratio=increase",
    "crop=1240:2204",
  ];
  if (colorGrade) {
    vfParts.push(colorGrade);
  }
  await runProcess(
    "ffmpeg",
    ["-y", "-i", inputPath, "-vf", vfParts.join(","), "-q:v", "2", outPath],
    { timeoutMs: 60_000 },
  );
  return outPath;
}

export async function extractCoverFrame(videoPath, outPngPath, timeSec = 1.0) {
  fs.mkdirSync(path.dirname(outPngPath), { recursive: true });
  await runProcess(
    "ffmpeg",
    ["-y", "-ss", String(Math.max(0, timeSec)), "-i", videoPath, "-frames:v", "1", outPngPath],
    { timeoutMs: 30_000 },
  );
  return outPngPath;
}

export async function prepareStudioPack(packDir, styleAssetsDir) {
  const { stdout } = await runProcess("python", [HELPER_PY, "prepare_studio_pack", packDir, styleAssetsDir], {
    timeoutMs: 120_000,
  });
  return JSON.parse(stdout.trim());
}

export async function generateVoicePreview(voiceId, cacheDir) {
  if (String(voiceId || "").startsWith("clone:")) {
    const cloneProf = getVoiceClone(voiceId);
    if (!cloneProf) throw new Error("Cloned voice not found");
    if (cloneProf.samplePath && fs.existsSync(cloneProf.samplePath)) {
      return cloneProf.samplePath;
    }
    const genOut = path.join(VOICE_CLONES_DIR, cloneProf.slug, "sample.wav");
    await synthesizeCharacterSpeech(
      `Hey! This is ${cloneProf.name}, speaking naturally in your video.`,
      genOut,
      { voiceId, fallbackSec: 2.5 },
    );
    return genOut;
  }
  const valid = AVAILABLE_TTS_VOICES.find((v) => v.id === voiceId) || AVAILABLE_TTS_VOICES[0];
  fs.mkdirSync(cacheDir, { recursive: true });
  const outPath = path.join(cacheDir, `${valid.id}.wav`);
  if (fs.existsSync(outPath) && fs.statSync(outPath).size > 2000) {
    return outPath;
  }
  const sampleText = `Hey, this is ${valid.label.split("—")[0].trim()}. I'll narrate your paper-cutout reel at this pace.`;
  await synthesizeCharacterSpeech(sampleText, outPath, { voiceId: valid.id, fallbackSec: 2.8 });
  return outPath;
}

export async function analyzeSpeechEnvelope(wavPath, fps = 18) {
  const { stdout } = await runProcess("python", [HELPER_PY, "analyze_speech_envelope", wavPath, String(fps)], {
    timeoutMs: 60_000,
  });
  return JSON.parse(stdout.trim());
}
