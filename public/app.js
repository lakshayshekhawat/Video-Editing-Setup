const state = {
  captionDirty: null, // project id whose caption box the owner has typed in (unsaved); otherwise the server-filled caption wins
  projects: [],
  activeProjectId: null,
  activeProjectByFormat: {},
  activeTab: "reel",
  styles: [],
  aiVideoStyle: null,
  paperCutStyle: null,
  voices: [],
  selectedStyleId: null,
  config: null,
  health: null,
  styleDraftId: null,
  blueprint: null,
  activeJobPoll: null,
  pages: [],
  pagesAvailable: true,
  activePageId: localStorage.getItem("rs.activePage") || "",
};

function projectMatchesPage(p) {
  return !state.activePageId || p.pageId === state.activePageId;
}

function pageById(id) {
  return state.pages.find((pg) => pg.id === id) || null;
}

function fileSlug(s, fallback) {
  const out = String(s || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return out || fallback;
}

// Downloads are named page-title-date so they're easy to find when posting.
function downloadBaseName(p) {
  const page = pageById(p.pageId);
  const date = new Date().toISOString().slice(0, 10);
  return `${fileSlug(page?.handle || page?.name, "reel-studio")}-${fileSlug(p.title, "untitled")}-${date}`;
}

const FORMAT_INFO = {
  reel: {
    tabId: "tab-reel",
    sidebarTitle: "Your Reels",
    defaultPrefix: "Reel",
    actionBtn: "Preview 4 Main Frames",
    storyLabel: "Story / What is this reel about? (optional)",
  },
  carousel: {
    tabId: "tab-carousel",
    sidebarTitle: "Your Carousels",
    defaultPrefix: "Carousel",
    actionBtn: "Generate Carousel Slides",
    storyLabel: "Topic / What should the carousel cover?",
  },
  "photo-post": {
    tabId: "tab-post",
    sidebarTitle: "Your Posts",
    defaultPrefix: "Post",
    actionBtn: "Generate Photo Post",
    storyLabel: "Topic / Caption headline idea (optional)",
  },
  "ai-video": {
    tabId: "tab-ai-video",
    sidebarTitle: "Your AI Videos",
    defaultPrefix: "AI Video",
    actionBtn: "Preview 4 Main Frames",
    storyLabel: "Story / Script",
  },
  "paper-cut": {
    tabId: "tab-paper-cut",
    sidebarTitle: "Your Paper-Cut Reels",
    defaultPrefix: "Paper-Cut",
    actionBtn: "Preview 4 Main Frames",
    storyLabel: "Story / Voiceover Script",
  },
};

function tabToFormat(tabName) {
  if (tabName === "carousel") return "carousel";
  if (tabName === "post") return "photo-post";
  if (tabName === "ai-video") return "ai-video";
  if (tabName === "paper-cut") return "paper-cut";
  return "reel";
}

const $ = (id) => document.getElementById(id);

/* ---------- UI helpers: icons, toasts, confirm-to-delete, dialogs ---------- */

const ICON_PATHS = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v1a7 7 0 0 0 14 0v-1M12 18v4"/>',
  upload: '<path d="M12 16V4M7 9l5-5 5 5M4 20h16"/>',
  download: '<path d="M12 4v12M7 11l5 5 5-5M4 20h16"/>',
  play: '<path class="solid" d="M7 4.5v15l12.5-7.5z"/>',
  pause: '<path class="solid" d="M6 4h4v16H6zM14 4h4v16h-4z"/>',
  stop: '<rect class="solid" x="6" y="6" width="12" height="12" rx="2"/>',
  record: '<circle class="solid" cx="12" cy="12" r="6"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.9-3.6M4 4v4h4M4 13a8 8 0 0 0 14.9 3.6M20 20v-4h-4"/>',
  undo: '<path d="M9 14L4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  sparkles: '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9zM19 16l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/>',
  wave: '<path d="M3 10v4M7 7v10M11 4v16M15 7v10M19 10v4"/>',
  sliders: '<path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/>',
  music: '<path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>',
  alert: '<path d="M12 3l10 18H2zM12 10v4M12 17.5v.5"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/>',
};

function icon(name) {
  const body = (ICON_PATHS[name] || "").replace(/ class="solid"/g, ' fill="currentColor" stroke="none"');
  return `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${body}</svg>`;
}

// Leading glyphs in button labels become SVG icons, so every label (static or set later) stays consistent.
const GLYPH_ICONS = [
  ["❚❚", "pause"], ["▶", "play"], ["■", "stop"], ["●", "record"], ["✓", "check"], ["✕", "x"],
  ["↻", "refresh"], ["↺", "undo"], ["✨", "sparkles"], ["🧬", "wave"], ["⬇", "download"],
  ["↑", "upload"], ["⚙", "sliders"], ["🎙", "mic"], ["♪", "music"], ["+", "plus"],
];
const ICON_TARGETS = ".btn, .icon-btn, .link-btn, .media-thumb > .muted";

function decorateIcons(root = document.body) {
  const els = [];
  if (root.matches?.(ICON_TARGETS)) els.push(root);
  root.querySelectorAll?.(ICON_TARGETS).forEach((el) => els.push(el));
  for (const el of els) {
    const textNode = [...el.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
    if (!textNode) continue;
    const raw = textNode.textContent.replace(/^\s+/, "");
    const hit = GLYPH_ICONS.find(([g]) => raw.startsWith(g) && (g !== "+" || raw.startsWith("+ ")));
    if (!hit) continue;
    const rest = raw.slice(hit[0].length).replace(/^\uFE0F/, "").trim();
    textNode.textContent = rest ? ` ${rest}` : "";
    el.insertAdjacentHTML("afterbegin", icon(hit[1]));
    if (!rest && el.title && !el.getAttribute("aria-label")) el.setAttribute("aria-label", el.title);
  }
}

let iconFrame = 0;
new MutationObserver(() => {
  if (iconFrame) return;
  iconFrame = requestAnimationFrame(() => {
    iconFrame = 0;
    decorateIcons(document.body);
  });
}).observe(document.documentElement, { childList: true, subtree: true, characterData: true });

function notify(message, kind = "error") {
  const region = $("toast-region");
  if (!region) return;
  const el = document.createElement("div");
  el.className = `toast is-${kind}`;
  el.innerHTML = `${icon(kind === "error" ? "alert" : kind === "ok" ? "check" : "info")}<div class="toast-msg"></div><button type="button" class="icon-btn" title="Dismiss">✕</button>`;
  el.querySelector(".toast-msg").textContent = String(message);
  const close = () => el.remove();
  el.querySelector("button").addEventListener("click", close);
  region.appendChild(el);
  setTimeout(close, kind === "error" ? 9000 : 4500);
}

// Two-step delete: first click arms the button ("Delete?"), second click within 3s confirms.
function confirmClick(btn, label = "Delete?") {
  if (btn.dataset.armed === "1") {
    clearTimeout(Number(btn.dataset.armTimer));
    return true;
  }
  const prevHtml = btn.innerHTML;
  btn.dataset.armed = "1";
  btn.classList.add("is-armed");
  btn.textContent = label;
  btn.setAttribute("aria-label", `${label} Click again to confirm`);
  btn.dataset.armTimer = String(
    setTimeout(() => {
      btn.dataset.armed = "";
      btn.classList.remove("is-armed");
      btn.innerHTML = prevHtml;
      btn.removeAttribute("aria-label");
    }, 3000),
  );
  return false;
}

const modalReturnFocus = new Map();
function openModal(id) {
  const modal = $(id);
  if (!modal) return;
  modalReturnFocus.set(id, document.activeElement);
  modal.classList.remove("hidden");
  const first =
    modal.querySelector(".modal-card select, .modal-card input:not([type=hidden]):not(.visually-hidden)") ||
    modal.querySelector(".modal-card .modal-actions button:not([disabled])") ||
    modal.querySelector(".modal-card button:not([disabled])");
  first?.focus();
}
function closeModal(id) {
  const modal = $(id);
  if (!modal || modal.classList.contains("hidden")) return;
  modal.classList.add("hidden");
  const back = modalReturnFocus.get(id);
  if (back && document.contains(back)) back.focus();
}

document.addEventListener("keydown", (e) => {
  const open = [...document.querySelectorAll(".modal:not(.hidden)")].pop();
  if (!open) return;
  if (e.key === "Escape") {
    e.preventDefault();
    if (open.id === "duration-modal") $("btn-dur-cancel")?.click();
    else closeModal(open.id);
    return;
  }
  if (e.key === "Tab") {
    const focusables = [...open.querySelectorAll("button:not([disabled]), input:not([disabled]), select, textarea, a[href], [tabindex='0']")].filter(
      (el) => el.offsetParent !== null || el.classList.contains("visually-hidden"),
    );
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }
});

// Make a div row behave like a button for keyboard users.
function makeKeyboardClickable(el) {
  el.setAttribute("tabindex", "0");
  if (!el.getAttribute("role")) el.setAttribute("role", "button");
  el.addEventListener("keydown", (e) => {
    if (e.target !== el) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      el.click();
    }
  });
}

async function api(url, opts = {}) {
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

async function ensureProjectForFormat(format) {
  const matching = state.projects.filter((p) => (p.format || "reel") === format && projectMatchesPage(p));
  const remembered = state.activeProjectByFormat[format];
  const picked = matching.find((p) => p.id === remembered) || matching[0] || null;
  state.activeProjectId = picked?.id || null;
  if (picked) state.activeProjectByFormat[format] = picked.id;
  renderProjectList();
  renderActiveProject();
}

function isStylesTab(t) {
  return t === "styles";
}

async function setTab(tabName) {
  state.activeTab = tabName;
  if (tabName !== "styles") state.lastCreateTab = tabName;
  document.querySelectorAll(".tab").forEach((b) => {
    const on = b.dataset.tab === tabName;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", on ? "true" : "false");
    b.tabIndex = on ? 0 : -1;
  });
  if (!isStylesTab(tabName)) $("view-create").setAttribute("aria-labelledby", `tab-${tabName}`);
  const isStyles = tabName === "styles";
  $("view-create").classList.toggle("active", !isStyles);
  $("view-styles").classList.toggle("active", isStyles);
  if (!isStyles) {
    const fmt = tabToFormat(tabName);
    await ensureProjectForFormat(fmt);
  }
}

async function refreshHealthAndConfig() {
  const health = await api("/api/health");
  state.health = health;
  state.config = health.config;

  const cfg = health.config;
  const needsRestart = health.studioVersion !== "2.1";
  const ollamaOk = Boolean(health.ollama?.running);
  const geminiOn = cfg.mode !== "offline" && cfg.hasGeminiKey;
  let pillText;
  let pillState = "ok";
  if (needsRestart) {
    pillText = "Restart needed (re-run start.bat)";
    pillState = "err";
  } else if (geminiOn) {
    pillText = ollamaOk ? "Gemini + offline AI backup" : "Gemini ready · basic backup";
    pillState = ollamaOk ? "ok" : "warn";
  } else if (ollamaOk) {
    pillText = "Offline AI only";
    pillState = cfg.mode === "offline" ? "ok" : "warn";
  } else {
    pillText = cfg.mode === "gemini" ? "Gemini key missing" : "No AI engine — add a Gemini key";
    pillState = "err";
  }
  $("engine-status-text").textContent = pillText;
  $("btn-settings").classList.toggle("is-warn", pillState === "warn");
  $("btn-settings").classList.toggle("is-err", pillState === "err");
  $("btn-settings").title = ollamaOk
    ? "AI engine settings"
    : "AI engine settings. Ollama is not running, so if Gemini fails the studio uses a basic built-in planner (plainer hooks and captions).";
  $("active-provider-note").textContent = needsRestart
    ? "Close the old Reel Studio window and re-run start.bat so the updated backend loads."
    : cfg.mode === "offline" || !cfg.hasGeminiKey
      ? "Using local offline engine (add a Gemini key in Settings for visual AI)."
      : health.ollama?.running
        ? "Using Gemini (falls back to offline AI if needed)."
        : "Using Gemini (falls back to a basic built-in planner if it fails).";

  $("cfg-mode").value = cfg.mode || "auto";
  $("cfg-gemini-model").value = cfg.geminiModel || "auto";
  $("cfg-ollama-model").value = cfg.ollamaModel || "llama3.2:3b";
  $("cfg-api-key").value = "";
  $("cfg-api-key").placeholder = cfg.hasGeminiKey ? "Key saved — paste a new one to replace it" : "Paste your Gemini API key...";
  $("cfg-key-hint").textContent = cfg.hasGeminiKey
    ? `Saved key ends in ${cfg.geminiKeyMasked.slice(-4)}. Leave the box empty to keep it.`
    : "Paste one free Gemini API key from Google AI Studio, or leave blank for offline mode.";

  const t = health.tools || {};
  const checks = [
    ["FFmpeg", t.ffmpeg],
    ["Whisper Speech", t.fasterWhisper],
    ["Scene Cuts", t.sceneDetect],
    ["OpenCV", t.openCv],
    ["Ollama AI", Boolean(health.ollama?.running)],
  ];
  $("tools-checklist").innerHTML = checks
    .map(([name, ok]) => `<span class="tool-tag ${ok ? "ok" : "miss"}">${icon(ok ? "check" : "x")} ${name}${ok ? "" : " (missing)"}</span>`)
    .join("");
}

async function refreshVoices() {
  try {
    const { voices, clones, cloneAvailable } = await api("/api/voices");
    state.voices = voices || [];
    state.voiceClones = clones || [];
    state.cloneAvailable = Boolean(cloneAvailable);
    const optsHtml = state.voices
      .map((v) => `<option value="${escapeHtml(v.id)}">${escapeHtml(v.label)}</option>`)
      .join("");
    for (const id of ["proj-voice", "proj-voice-lakshay", "proj-voice-claude", "proj-voice-ann"]) {
      const sel = $(id);
      if (sel) {
        const prev = sel.value;
        sel.innerHTML = optsHtml;
        if (prev && Array.from(sel.options).some((o) => o.value === prev)) {
          sel.value = prev;
        }
      }
    }
    renderCloneListUi();
    if ($("proj-audio-mode")?.value === "hybrid") {
      renderHybridLinesUi();
    }
  } catch {
    state.voices = [];
    state.voiceClones = [];
  }
}

const cloneRecState = {
  stream: null,
  recorder: null,
  chunks: [],
  blob: null,
  filename: "clone-ref.wav",
  objUrl: null,
};

function renderCloneListUi() {
  const wrap = $("clone-list-wrap");
  if (!wrap) return;
  const clones = state.voiceClones || [];
  if (!clones.length) {
    wrap.innerHTML = `<div class="muted" style="font-size:12px;">No cloned voices created yet.</div>`;
    return;
  }
  wrap.innerHTML = clones
    .map(
      (c) => `
      <div class="hybrid-line-card is-user-line">
        <div class="hybrid-line-top">
          <div class="hybrid-line-text"><strong>${escapeHtml(c.name)}</strong><div class="muted" style="font-size:11px;">Ready in all AI voice dropdowns</div></div>
          <div class="inline-actions">
            ${c.sampleUrl ? `<button type="button" class="btn btn-sm btn-ghost" data-clone-prev="${escapeHtml(c.sampleUrl)}">▶ Preview Clone</button>` : ""}
            <button type="button" class="icon-btn" data-clone-del="${escapeHtml(c.slug)}" title="Delete clone">✕</button>
          </div>
        </div>
      </div>`,
    )
    .join("");
  wrap.querySelectorAll("[data-clone-prev]").forEach((b) => {
    b.addEventListener("click", () => {
      const aud = $("voice-preview-audio");
      if (!aud) return;
      aud.src = `${b.dataset.clonePrev}?t=${Date.now()}`;
      aud.play().catch(() => {});
    });
  });
  wrap.querySelectorAll("[data-clone-del]").forEach((b) => {
    b.addEventListener("click", async () => {
      if (!confirmClick(b)) return;
      await api(`/api/voices/clone/${encodeURIComponent(b.dataset.cloneDel)}`, { method: "DELETE" });
      await refreshVoices();
    });
  });
}

function setCloneSampleBlob(blob, filename, label) {
  cloneRecState.blob = blob;
  cloneRecState.filename = filename || "clone-ref.wav";
  if (cloneRecState.objUrl) URL.revokeObjectURL(cloneRecState.objUrl);
  cloneRecState.objUrl = URL.createObjectURL(blob);
  const pl = $("clone-ref-player");
  if (pl) {
    pl.src = cloneRecState.objUrl;
    pl.load();
    pl.classList.remove("hidden");
  }
  if ($("clone-sample-status")) $("clone-sample-status").textContent = label || filename;
  if ($("btn-create-clone")) $("btn-create-clone").disabled = false;
}

function openCloneVoiceModal() {
  const modal = $("clone-voice-modal");
  if (!modal) return;
  const proj = state.projects.find((x) => x.id === state.activeProjectId);
  const latestRec = (proj?.media || []).find((m) => m.role === "voiceover" || m.role === "line_vo");
  const useLatestBtn = $("btn-clone-use-latest");
  if (useLatestBtn) {
    useLatestBtn.classList.toggle("hidden", !latestRec?.url);
    useLatestBtn.dataset.url = latestRec?.url || "";
    useLatestBtn.dataset.fname = latestRec?.filename || "sample.wav";
  }
  renderCloneListUi();
  openModal("clone-voice-modal");
}

async function playVoiceSample(voiceId, btn, checkEnabledFn = null) {
  const aud = $("voice-preview-audio");
  if (!aud) return;
  if (!aud.paused && aud.dataset.btnId === btn.id) {
    aud.pause();
    aud.currentTime = 0;
    btn.textContent = "▶ Preview";
    return;
  }
  const orig = "▶ Preview";
  btn.disabled = true;
  btn.textContent = "Loading...";
  try {
    aud.dataset.btnId = btn.id || "";
    aud.src = `/api/voices/preview?voice=${encodeURIComponent(voiceId || "am_michael")}&t=${Date.now()}`;
    aud.onended = () => {
      btn.textContent = orig;
    };
    await aud.play();
    btn.textContent = "■ Stop";
  } catch (err) {
    notify(`Preview failed: ${err.message}`);
    btn.textContent = orig;
  } finally {
    btn.disabled = checkEnabledFn ? !checkEnabledFn() : false;
  }
}

function updateVoiceControlsState() {
  const sel = $("proj-voice");
  const btn = $("btn-preview-voice");
  const audioMode = $("proj-audio-mode")?.value || "auto";
  const fmt = tabToFormat(state.activeTab);
  const isVideoFmt = fmt === "reel" || fmt === "ai-video" || fmt === "paper-cut";
  const isAiVoiceMode = audioMode === "tts" || audioMode === "hybrid";

  if (sel && btn) {
    sel.disabled = !isAiVoiceMode;
    btn.disabled = !isAiVoiceMode;
    if (!isAiVoiceMode) {
      const aud = $("voice-preview-audio");
      if (aud && !aud.paused) {
        aud.pause();
        aud.currentTime = 0;
      }
      btn.textContent = "▶ Preview";
    }
  }

  const aiCastBox = $("field-ai-cast-voices");
  if (aiCastBox) {
    aiCastBox.classList.toggle("hidden", fmt !== "ai-video" || !isAiVoiceMode);
    if ($("proj-voice-lakshay")) {
      const disableLakshayAi = audioMode === "hybrid" || !isAiVoiceMode;
      $("proj-voice-lakshay").disabled = disableLakshayAi;
      $("btn-prev-lakshay").disabled = disableLakshayAi;
    }
    if ($("proj-voice-claude")) {
      $("proj-voice-claude").disabled = !isAiVoiceMode;
      $("btn-prev-claude").disabled = !isAiVoiceMode;
    }
    if ($("proj-voice-ann")) {
      $("proj-voice-ann").disabled = !isAiVoiceMode;
      $("btn-prev-ann").disabled = !isAiVoiceMode;
    }
  }

  const recBox = $("field-voice-recorder");
  if (recBox) {
    recBox.classList.toggle("hidden", !(isVideoFmt && audioMode === "voiceover"));
  }
  const hybBox = $("field-voice-hybrid");
  if (hybBox) {
    hybBox.classList.toggle("hidden", !(isVideoFmt && audioMode === "hybrid"));
    if (isVideoFmt && audioMode === "hybrid") {
      refreshHybridLines();
    }
  }
  syncRecorderProjectUI();
}

const rec = {
  stream: null,
  recorder: null,
  chunks: [],
  blob: null,
  filename: "voice-recording.wav",
  objectUrl: null,
  audioCtx: null,
  analyser: null,
  meterRaf: null,
  timerInt: null,
  elapsedMs: 0,
  lastTick: 0,
  mode: "idle", // "idle" | "recording" | "paused" | "ready"
  projectId: null,
  targetLineIndex: null,
};

function formatRecTime(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = String(Math.floor(totalSec / 60)).padStart(2, "0");
  const s = String(totalSec % 60).padStart(2, "0");
  return `${m}:${s}`;
}

function drawRecMeter(level = 0) {
  for (const id of ["rec-meter", "hyb-meter"]) {
    const canvas = $(id);
    if (!canvas) continue;
    const ctx = canvas.getContext("2d");
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    const bars = id === "hyb-meter" ? 14 : 24;
    const gap = 3;
    const bw = (w - gap * (bars - 1)) / bars;
    for (let i = 0; i < bars; i++) {
      const threshold = (i + 1) / bars;
      const active = level >= threshold * 0.72;
      const bh = active ? Math.max(6, Math.round(h * Math.min(1, 0.35 + level * 0.75))) : 4;
      ctx.fillStyle = active ? (threshold > 0.8 ? "#ef4444" : "#22c55e") : "rgba(255,255,255,0.18)";
      ctx.fillRect(i * (bw + gap), Math.round((h - bh) / 2), bw, bh);
    }
  }
}

async function refreshMicDevices() {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  try {
    const devs = await navigator.mediaDevices.enumerateDevices();
    const mics = devs.filter((d) => d.kind === "audioinput");
    const curVal = state.selectedMicId || "";
    const opts = `<option value="">Default Microphone</option>` + mics
      .map((m, idx) => `<option value="${escapeHtml(m.deviceId)}" ${m.deviceId === curVal ? "selected" : ""}>${escapeHtml(m.label || `Microphone ${idx + 1}`)}</option>`)
      .join("");
    for (const id of ["rec-mic-select", "hyb-mic-select"]) {
      const el = $(id);
      if (el) el.innerHTML = opts;
    }
  } catch {
    // ignore
  }
}

function audioBufferToWavBlob(audioBuffer) {
  const numChannels = audioBuffer.numberOfChannels || 1;
  const sampleRate = audioBuffer.sampleRate || 44100;
  const length = audioBuffer.length;
  const mono = new Float32Array(length);
  for (let ch = 0; ch < numChannels; ch++) {
    const data = audioBuffer.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      mono[i] += data[i] / numChannels;
    }
  }
  let maxAbs = 0;
  for (let i = 0; i < length; i++) {
    const a = Math.abs(mono[i]);
    if (a > maxAbs) maxAbs = a;
  }
  // Auto-gain normalize quiet mics safely so playback is clearly audible
  const gain = maxAbs >= 0.0015 && maxAbs < 0.6 ? Math.min(8, 0.78 / maxAbs) : 1;

  const buffer = new ArrayBuffer(44 + length * 2);
  const view = new DataView(buffer);
  const writeStr = (off, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + length * 2, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, length * 2, true);
  let offset = 44;
  for (let i = 0; i < length; i++) {
    const s = Math.max(-1, Math.min(1, mono[i] * gain));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }
  return { blob: new Blob([buffer], { type: "audio/wav" }), silent: maxAbs < 0.0004, peak: maxAbs };
}

async function stopRecHardware() {
  if (rec.timerInt) {
    clearInterval(rec.timerInt);
    rec.timerInt = null;
  }
  if (rec.meterRaf) {
    cancelAnimationFrame(rec.meterRaf);
    rec.meterRaf = null;
  }
  if (rec.stream) {
    rec.stream.getTracks().forEach((t) => t.stop());
    rec.stream = null;
  }
  if (rec.audioCtx) {
    await rec.audioCtx.close().catch(() => {});
    rec.audioCtx = null;
    rec.analyser = null;
  }
  drawRecMeter(0);
}

async function togglePlayAudioEl(aud, btn) {
  if (!aud) return;
  if (!aud.paused) {
    aud.pause();
    if (btn) btn.textContent = "▶ Play";
    return;
  }
  // Pause any other open audio players so clips don't talk over each other
  document.querySelectorAll("audio").forEach((other) => {
    if (other !== aud && !other.paused) {
      other.pause();
    }
  });
  try {
    aud.muted = false;
    aud.volume = 1.0;
    if (aud.readyState === 0) aud.load();
    if (aud.ended) aud.currentTime = 0;
    await aud.play();
    if (btn) btn.textContent = "❚❚ Pause";
  } catch (err) {
    if (btn) btn.textContent = "▶ Play";
    notify(`Could not play audio: ${err.message}`);
  }
}

function clearLocalRecording({ resetProjectSwitch = false } = {}) {
  if (rec.mode === "recording" || rec.mode === "paused") {
    try {
      rec.recorder?.stop();
    } catch {
      // ignore
    }
    stopRecHardware();
  }
  if (rec.objectUrl) {
    URL.revokeObjectURL(rec.objectUrl);
    rec.objectUrl = null;
  }
  rec.blob = null;
  rec.chunks = [];
  rec.elapsedMs = 0;
  rec.mode = "idle";
  if (!resetProjectSwitch) {
    const aud = $("rec-audio-player");
    if (aud) {
      aud.pause();
      aud.removeAttribute("src");
      aud.load();
    }
  }
  if ($("rec-timer")) $("rec-timer").textContent = "00:00";
  syncRecorderProjectUI();
}

function syncRecorderProjectUI() {
  const startBtn = $("btn-rec-start");
  const pauseBtn = $("btn-rec-pause");
  const stopBtn = $("btn-rec-stop");
  const statusEl = $("rec-status");
  const bar = $("rec-playback-bar");
  const aud = $("rec-audio-player");
  const dlBtn = $("btn-rec-download");
  const useBtn = $("btn-rec-use");
  const clearBtn = $("btn-rec-clear");
  const playBtn = $("btn-rec-play");
  const badge = $("rec-active-badge");
  if (!startBtn) return;

  const proj = state.projects.find((x) => x.id === state.activeProjectId);
  if (rec.projectId && proj && rec.projectId !== proj.id && rec.mode === "idle") {
    if (rec.objectUrl) {
      URL.revokeObjectURL(rec.objectUrl);
      rec.objectUrl = null;
    }
    rec.blob = null;
  }
  rec.projectId = proj?.id || null;

  const savedVo = (proj?.media || []).find((m) => m.role === "voiceover");
  if (badge) {
    if (savedVo) {
      const durTxt = savedVo.duration ? ` (${savedVo.duration.toFixed(1)}s)` : "";
      badge.textContent = `Active in video: ${savedVo.filename}${durTxt}`;
      badge.classList.add("is-ready");
    } else {
      badge.textContent = "No custom voiceover set yet";
      badge.classList.remove("is-ready");
    }
  }

  const isRec = rec.mode === "recording" || rec.mode === "paused";
  startBtn.disabled = isRec;
  startBtn.classList.toggle("is-recording", rec.mode === "recording");
  pauseBtn.disabled = !isRec;
  pauseBtn.textContent = rec.mode === "paused" ? "▶ Resume" : "❚❚ Pause";
  stopBtn.disabled = !isRec;

  if (rec.mode === "recording") {
    statusEl.textContent = "Recording... speak naturally";
  } else if (rec.mode === "paused") {
    statusEl.textContent = "Paused";
  } else if (rec.blob && rec.objectUrl) {
    statusEl.textContent = `Take ready (${formatRecTime(rec.elapsedMs)}) — play back, download, or click Use in Video`;
  } else if (savedVo) {
    statusEl.textContent = "Using uploaded/recorded voiceover (you can record a new take anytime)";
  } else {
    statusEl.textContent = "Click Record to speak into your mic, or upload an audio file";
  }

  const showSourceUrl = !isRec && (rec.objectUrl || savedVo?.url);
  if (showSourceUrl) {
    bar.classList.remove("hidden");
    if (aud.getAttribute("src") !== showSourceUrl) {
      aud.src = showSourceUrl;
      aud.load();
    }
    aud.muted = false;
    aud.volume = 1.0;
    dlBtn.classList.remove("hidden");
    dlBtn.href = showSourceUrl;
    dlBtn.download = rec.objectUrl ? rec.filename : savedVo?.filename || "voiceover.wav";
    useBtn.classList.toggle("hidden", !rec.blob);
    clearBtn.textContent = rec.blob ? "↻ Re-record" : "● New Take";
    playBtn.textContent = aud.paused ? "▶ Play" : "❚❚ Pause";

    const polBar = $("rec-polish-bar");
    if (polBar) {
      const showPolish = !rec.blob && Boolean(savedVo?.id);
      polBar.classList.toggle("hidden", !showPolish);
      if (showPolish && savedVo.audioEdits) {
        $("rec-pol-punch").checked = savedVo.audioEdits.studioPunch !== false;
        const spd = Number(savedVo.audioEdits.speed || 1.0);
        $("rec-pol-speed").value = String(spd);
        $("rec-pol-speed-val").textContent = `${spd.toFixed(2)}x`;
        $("rec-pol-ss").value = String(savedVo.audioEdits.trimStartSec || 0);
        $("rec-pol-se").value = String(savedVo.audioEdits.trimEndSec || 0);
      }
    }
  } else {
    bar.classList.add("hidden");
    $("rec-polish-bar")?.classList.add("hidden");
  }
}

async function applyAudioPolish(mediaId, opts, previewAudioSelector = null) {
  if (!state.activeProjectId || !mediaId) return;
  const res = await api(`/api/projects/${state.activeProjectId}/media/${mediaId}/polish`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(opts),
  });
  await refreshProjects(state.activeProjectId);
  if (previewAudioSelector) {
    const aud = document.querySelector(previewAudioSelector);
    if (aud && res?.item?.url) {
      aud.src = res.item.url;
      aud.load();
      aud.play().catch(() => {});
    }
  }
}

async function startVoiceRecording(lineIndex = null) {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    notify("Your browser does not support in-app microphone recording. Use Upload Audio File instead.");
    return;
  }
  clearLocalRecording();
  try {
    const audioConstraint = state.selectedMicId ? { deviceId: { exact: state.selectedMicId } } : true;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraint });
    refreshMicDevices();
    rec.stream = stream;
    const mimeCandidates = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];
    const chosenMime = mimeCandidates.find((m) => MediaRecorder.isTypeSupported?.(m)) || "";
    const recorder = chosenMime ? new MediaRecorder(stream, { mimeType: chosenMime }) : new MediaRecorder(stream);
    rec.recorder = recorder;
    rec.chunks = [];
    rec.elapsedMs = 0;
    rec.lastTick = Date.now();
    rec.mode = "recording";
    rec.projectId = state.activeProjectId;
    rec.targetLineIndex = lineIndex !== null && lineIndex !== undefined ? Number(lineIndex) : null;

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx) {
      rec.audioCtx = new AudioCtx();
      const srcNode = rec.audioCtx.createMediaStreamSource(stream);
      rec.analyser = rec.audioCtx.createAnalyser();
      rec.analyser.fftSize = 256;
      srcNode.connect(rec.analyser);
      const bins = new Uint8Array(rec.analyser.frequencyBinCount);
      const drawLoop = () => {
        if (rec.mode === "recording" && rec.analyser) {
          rec.analyser.getByteTimeDomainData(bins);
          let peak = 0;
          for (let i = 0; i < bins.length; i++) {
            const v = Math.abs(bins[i] - 128) / 128;
            if (v > peak) peak = v;
          }
          drawRecMeter(Math.min(1, peak * 2.4));
        } else {
          drawRecMeter(0);
        }
        if (rec.mode === "recording" || rec.mode === "paused") {
          rec.meterRaf = requestAnimationFrame(drawLoop);
        }
      };
      rec.meterRaf = requestAnimationFrame(drawLoop);
    }

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) rec.chunks.push(ev.data);
    };

    recorder.onstop = async () => {
      await stopRecHardware();
      const lineIdx = rec.targetLineIndex;
      rec.targetLineIndex = null;
      if (!rec.chunks.length) {
        rec.mode = "idle";
        syncRecorderProjectUI();
        if (lineIdx !== null) renderHybridLinesUi();
        return;
      }
      const rawType = recorder.mimeType || "audio/webm";
      const rawBlob = new Blob(rec.chunks, { type: rawType });
      let finalBlob = rawBlob;
      let ext = rawType.includes("ogg") ? "ogg" : rawType.includes("mp4") ? "m4a" : "webm";
      let capturedSilence = false;
      try {
        const AudioCtxDecode = window.AudioContext || window.webkitAudioContext;
        if (AudioCtxDecode) {
          const decCtx = new AudioCtxDecode();
          const audioBuf = await decCtx.decodeAudioData(await rawBlob.arrayBuffer());
          const wavRes = audioBufferToWavBlob(audioBuf);
          finalBlob = wavRes.blob;
          capturedSilence = wavRes.silent;
          ext = "wav";
          await decCtx.close().catch(() => {});
        }
      } catch {
        // Fallback to native container
      }
      if (capturedSilence) {
        const msg = "Your microphone recorded silence. Try selecting a different Microphone from the dropdown or check Windows mic mute.";
        if ($("rec-status")) $("rec-status").textContent = msg;
        notify(msg);
      }
      const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      if (lineIdx !== null && state.activeProjectId) {
        rec.mode = "idle";
        rec.blob = null;
        const fname = `line-${lineIdx + 1}-${stamp}.${ext}`;
        const url = `/api/projects/${state.activeProjectId}/upload?filename=${encodeURIComponent(fname)}&role=line_vo&lineIndex=${lineIdx}&replace=1`;
        await api(url, { method: "PUT", body: finalBlob });
        await refreshProjects(state.activeProjectId);
        return;
      }
      rec.blob = finalBlob;
      rec.filename = `voiceover-${stamp}.${ext}`;
      if (rec.objectUrl) URL.revokeObjectURL(rec.objectUrl);
      rec.objectUrl = URL.createObjectURL(finalBlob);
      rec.mode = "ready";
      syncRecorderProjectUI();
    };

    rec.timerInt = setInterval(() => {
      if (rec.mode === "recording") {
        const now = Date.now();
        rec.elapsedMs += now - rec.lastTick;
        rec.lastTick = now;
        const tStr = formatRecTime(rec.elapsedMs);
        if (rec.targetLineIndex !== null) {
          const el = $(`hyb-timer-${rec.targetLineIndex}`);
          if (el) el.textContent = tStr;
        } else if ($("rec-timer")) {
          $("rec-timer").textContent = tStr;
        }
      }
    }, 200);

    recorder.start(250);
    if (rec.targetLineIndex !== null) renderHybridLinesUi();
    else syncRecorderProjectUI();
  } catch (err) {
    stopRecHardware();
    rec.mode = "idle";
    rec.targetLineIndex = null;
    syncRecorderProjectUI();
    renderHybridLinesUi();
    notify(`Microphone unavailable: ${err.message}`);
  }
}

function togglePauseVoiceRecording() {
  if (!rec.recorder) return;
  if (rec.mode === "recording" && typeof rec.recorder.pause === "function") {
    rec.elapsedMs += Date.now() - rec.lastTick;
    rec.recorder.pause();
    rec.mode = "paused";
  } else if (rec.mode === "paused" && typeof rec.recorder.resume === "function") {
    rec.lastTick = Date.now();
    rec.recorder.resume();
    rec.mode = "recording";
  }
  if (rec.targetLineIndex !== null) renderHybridLinesUi();
  else syncRecorderProjectUI();
}

function stopVoiceRecording() {
  if (!rec.recorder || (rec.mode !== "recording" && rec.mode !== "paused")) return;
  if (rec.mode === "recording") {
    rec.elapsedMs += Date.now() - rec.lastTick;
    $("rec-timer").textContent = formatRecTime(rec.elapsedMs);
  }
  rec.recorder.stop();
}

async function useRecordingInVideo() {
  if (!rec.blob || !state.activeProjectId) return;
  const btn = $("btn-rec-use");
  btn.disabled = true;
  btn.textContent = "Saving to video...";
  try {
    $("proj-audio-mode").value = "voiceover";
    await saveActiveProjectFields();
    const url = `/api/projects/${state.activeProjectId}/upload?filename=${encodeURIComponent(rec.filename)}&role=voiceover&replace=1`;
    await api(url, { method: "PUT", body: rec.blob });
    rec.blob = null;
    if (rec.objectUrl) {
      URL.revokeObjectURL(rec.objectUrl);
      rec.objectUrl = null;
    }
    rec.mode = "idle";
    await refreshProjects(state.activeProjectId);
  } catch (err) {
    notify(`Could not save recording: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = "✓ Use in Video";
  }
}

async function refreshHybridLines() {
  const p = state.projects.find((x) => x.id === state.activeProjectId);
  const listEl = $("hybrid-lines-list");
  if (!p || !listEl) return;
  const fmt = p.format || "reel";
  const storyPrompt = $("proj-story")?.value ?? p.storyPrompt ?? "";
  const castMode = $("proj-character")?.value || "both";
  try {
    const { lines } = await api("/api/scripts/parse", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ storyPrompt, format: fmt, castMode }),
    });
    state.hybridParsedLines = lines || [];
  } catch {
    state.hybridParsedLines = [];
  }
  renderHybridLinesUi();
}

function renderHybridLinesUi() {
  const p = state.projects.find((x) => x.id === state.activeProjectId);
  const listEl = $("hybrid-lines-list");
  if (!p || !listEl) return;
  const lines = state.hybridParsedLines || [];
  if (!lines.length) {
    listEl.innerHTML = `<div class="muted" style="font-size:12px;">Write or paste your script above, then click <strong>Sync lines from script</strong> to record your lines and pick AI voices.</div>`;
    return;
  }

  const lineVoices = p.lineVoices && typeof p.lineVoices === "object" ? p.lineVoices : {};
  const lineVoMap = new Map();
  for (const m of p.media || []) {
    if (m.role === "line_vo" && m.lineIndex !== undefined && m.lineIndex !== null) {
      lineVoMap.set(Number(m.lineIndex), m);
    }
  }
  const fmt = p.format || "reel";
  const voiceLakshay = $("proj-voice-lakshay")?.value || p.voiceLakshay || "am_michael";
  const voiceClaude = $("proj-voice-claude")?.value || p.voiceClaude || "bm_george";
  const voiceAnn = $("proj-voice-ann")?.value || p.voiceAnnouncement || "af_nova";
  const defaultNarVoice = $("proj-voice")?.value || p.voiceId || "am_michael";

  listEl.innerHTML = lines
    .map((ln) => {
      const i = ln.index;
      const ov = lineVoices[String(i)] || lineVoices[i] || {};
      const effSpeaker = ov.speaker || ln.speaker || "lakshay";
      const defaultIsRecord = ln.hasExplicitSpeaker || fmt === "ai-video" ? effSpeaker === "lakshay" && !ln.silent : i % 2 === 0;
      const modeVal = ov.mode || (defaultIsRecord ? "record" : "ai");

      let selVal = "record";
      if (modeVal === "ai") {
        if (ov.voiceId) selVal = `voice:${ov.voiceId}`;
        else if (effSpeaker === "claude") selVal = "ai:claude";
        else if (effSpeaker === "announcement") selVal = "ai:announcement";
        else selVal = "ai:lakshay";
      }

      const aiVoiceOptions = [
        `<option value="record" ${selVal === "record" ? "selected" : ""}>My voice (record)</option>`,
        ...(fmt === "ai-video"
          ? [
              `<option value="ai:claude" ${selVal === "ai:claude" ? "selected" : ""}>AI: Claude voice</option>`,
              `<option value="ai:announcement" ${selVal === "ai:announcement" ? "selected" : ""}>AI: Announcement / narration</option>`,
              `<option value="ai:lakshay" ${selVal === "ai:lakshay" ? "selected" : ""}>AI: Lakshay voice</option>`,
            ]
          : [
              `<option value="ai:announcement" ${selVal === "ai:announcement" ? "selected" : ""}>AI: Narrator voice</option>`,
            ]),
        ...state.voices.map(
          (v) => `<option value="voice:${escapeHtml(v.id)}" ${selVal === `voice:${v.id}` ? "selected" : ""}>AI: ${escapeHtml(v.label)}</option>`,
        ),
      ].join("");

      const savedVo = lineVoMap.get(i);
      const isRecThisLine = (rec.mode === "recording" || rec.mode === "paused") && rec.targetLineIndex === i;
      const resolvedAiVoice = ov.voiceId
        ? ov.voiceId
        : fmt === "ai-video"
          ? effSpeaker === "claude"
            ? voiceClaude
            : effSpeaker === "announcement"
              ? voiceAnn
              : voiceLakshay
          : defaultNarVoice;
      const resolvedAiLabel = state.voices.find((v) => v.id === resolvedAiVoice)?.label || resolvedAiVoice;

      let controlsHtml = "";
      if (ln.silent) {
        controlsHtml = `<div class="muted" style="font-size:11px;">On-screen end card (silent visual beat)</div>`;
      } else if (selVal === "record") {
        controlsHtml = `
          <div class="hybrid-line-controls">
            <button type="button" class="btn btn-sm btn-rec ${isRecThisLine && rec.mode === "recording" ? "is-recording" : ""}" data-hyb-rec="${i}" ${rec.mode === "recording" || rec.mode === "paused" ? "disabled" : ""}>● Record</button>
            ${
              isRecThisLine
                ? `<button type="button" class="btn btn-sm btn-ghost" data-hyb-pause="${i}">${rec.mode === "paused" ? "▶ Resume" : "❚❚ Pause"}</button>
                   <button type="button" class="btn btn-sm btn-ghost" data-hyb-stop="${i}">■ Stop</button>
                   <span id="hyb-timer-${i}" class="rec-timer">${formatRecTime(rec.elapsedMs)}</span>`
                : ""
            }
            <label class="btn btn-sm btn-ghost">↑ Upload<input type="file" accept="audio/*" class="visually-hidden" data-hyb-upload="${i}" /></label>
            ${
              savedVo
                ? `<audio controls preload="auto" data-hyb-audio="${i}" src="${savedVo.url}"></audio>
                   <button type="button" class="btn btn-sm btn-ghost" data-hyb-pol-toggle="${i}">⚙ Polish</button>
                   <a class="btn btn-sm btn-ghost" href="${savedVo.url}" download="${escapeHtml(savedVo.filename)}" title="Download take">⬇</a>
                   <button type="button" class="icon-btn" data-hyb-del="${savedVo.id}" title="Remove take">✕</button>`
                : `<span class="muted" style="font-size:11px;">No take yet (falls back to AI voice if blank)</span>`
            }
          </div>
          ${
            savedVo
              ? `<div class="polish-bar ${state.openPolishLineIdx === i ? "" : "hidden"}" data-hyb-pol-box="${i}">
                   <label class="polish-chk"><input type="checkbox" data-hyb-punch="${i}" ${savedVo.audioEdits?.studioPunch === false ? "" : "checked"} /> Studio punch</label>
                   <label class="polish-num">Speed <input type="range" min="0.9" max="1.25" step="0.05" value="${Number(savedVo.audioEdits?.speed || 1.0)}" data-hyb-spd="${i}" /> <span data-hyb-spd-lbl="${i}">${Number(savedVo.audioEdits?.speed || 1.0).toFixed(2)}x</span></label>
                   <label class="polish-num">Trim Start <input type="number" min="0" max="10" step="0.1" value="${Number(savedVo.audioEdits?.trimStartSec || 0)}" data-hyb-ss="${i}" /></label>
                   <label class="polish-num">Trim End <input type="number" min="0" max="10" step="0.1" value="${Number(savedVo.audioEdits?.trimEndSec || 0)}" data-hyb-se="${i}" /></label>
                   <button type="button" class="btn btn-sm btn-accent" data-hyb-pol-apply="${savedVo.id}" data-line-idx="${i}">✓ Apply &amp; Play</button>
                   <button type="button" class="btn btn-sm btn-ghost" data-hyb-pol-reset="${savedVo.id}" data-line-idx="${i}">↺ Reset</button>
                 </div>`
              : ""
          }`;
      } else {
        controlsHtml = `
          <div class="hybrid-line-controls">
            <span class="rec-badge">Using ${escapeHtml(resolvedAiLabel)}</span>
            <button type="button" class="btn btn-sm btn-ghost" id="hyb-prev-btn-${i}" data-hyb-prev="${escapeHtml(resolvedAiVoice)}">▶ Preview AI Voice</button>
          </div>`;
      }

      return `
        <div class="hybrid-line-card ${selVal === "record" ? "is-user-line" : "is-ai-line"}">
          <div class="hybrid-line-top">
            <div class="hybrid-line-text"><span class="hybrid-line-num">Line ${i + 1}${savedVo && selVal === "record" ? ` · recorded ${savedVo.duration ? `${savedVo.duration.toFixed(1)}s` : ""}` : ""}</span>${escapeHtml(ln.text)}</div>
            ${
              ln.silent
                ? ""
                : `<select class="hybrid-role-sel" data-hyb-role="${i}">${aiVoiceOptions}</select>`
            }
          </div>
          ${controlsHtml}
        </div>`;
    })
    .join("");

  listEl.querySelectorAll("[data-hyb-role]").forEach((sel) => {
    sel.addEventListener("change", async () => {
      const idx = Number(sel.dataset.hybRole);
      const val = sel.value;
      const proj = state.projects.find((x) => x.id === state.activeProjectId);
      if (!proj) return;
      const nextLv = { ...(proj.lineVoices || {}) };
      if (val === "record") {
        nextLv[String(idx)] = { mode: "record", speaker: "lakshay" };
      } else if (val === "ai:claude") {
        nextLv[String(idx)] = { mode: "ai", speaker: "claude", voiceId: "" };
      } else if (val === "ai:announcement") {
        nextLv[String(idx)] = { mode: "ai", speaker: "announcement", voiceId: "" };
      } else if (val === "ai:lakshay") {
        nextLv[String(idx)] = { mode: "ai", speaker: "lakshay", voiceId: "" };
      } else if (val.startsWith("voice:")) {
        nextLv[String(idx)] = { mode: "ai", speaker: lines[idx]?.speaker || "announcement", voiceId: val.slice(6) };
      }
      proj.lineVoices = nextLv;
      await api(`/api/projects/${proj.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lineVoices: nextLv }),
      });
      renderHybridLinesUi();
    });
  });

  listEl.querySelectorAll("[data-hyb-rec]").forEach((b) => {
    b.addEventListener("click", () => startVoiceRecording(Number(b.dataset.hybRec)));
  });
  listEl.querySelectorAll("[data-hyb-pause]").forEach((b) => {
    b.addEventListener("click", togglePauseVoiceRecording);
  });
  listEl.querySelectorAll("[data-hyb-stop]").forEach((b) => {
    b.addEventListener("click", stopVoiceRecording);
  });
  listEl.querySelectorAll("[data-hyb-upload]").forEach((inp) => {
    inp.addEventListener("change", async (e) => {
      const f = e.target.files?.[0];
      const idx = Number(inp.dataset.hybUpload);
      if (!f || !state.activeProjectId) return;
      const url = `/api/projects/${state.activeProjectId}/upload?filename=${encodeURIComponent(f.name)}&role=line_vo&lineIndex=${idx}&replace=1`;
      await api(url, { method: "PUT", body: f });
      await refreshProjects(state.activeProjectId);
    });
  });
  listEl.querySelectorAll("[data-hyb-del]").forEach((b) => {
    b.addEventListener("click", async () => {
      if (!state.activeProjectId) return;
      if (!confirmClick(b, "Remove?")) return;
      await api(`/api/projects/${state.activeProjectId}/media/${b.dataset.hybDel}`, { method: "DELETE" });
      await refreshProjects(state.activeProjectId);
    });
  });
  listEl.querySelectorAll("[data-hyb-prev]").forEach((b) => {
    b.addEventListener("click", () => playVoiceSample(b.dataset.hybPrev, b));
  });
  listEl.querySelectorAll("[data-hyb-pol-toggle]").forEach((b) => {
    b.addEventListener("click", () => {
      const idx = Number(b.dataset.hybPolToggle);
      state.openPolishLineIdx = state.openPolishLineIdx === idx ? null : idx;
      const box = listEl.querySelector(`[data-hyb-pol-box="${idx}"]`);
      if (box) box.classList.toggle("hidden", state.openPolishLineIdx !== idx);
    });
  });
  listEl.querySelectorAll("[data-hyb-spd]").forEach((rng) => {
    rng.addEventListener("input", () => {
      const idx = rng.dataset.hybSpd;
      const lbl = listEl.querySelector(`[data-hyb-spd-lbl="${idx}"]`);
      if (lbl) lbl.textContent = `${Number(rng.value).toFixed(2)}x`;
    });
  });
  listEl.querySelectorAll("[data-hyb-pol-apply]").forEach((b) => {
    b.addEventListener("click", async () => {
      const idx = Number(b.dataset.lineIdx);
      const mid = b.dataset.hybPolApply;
      state.openPolishLineIdx = idx;
      b.disabled = true;
      b.textContent = "Polishing...";
      try {
        await applyAudioPolish(
          mid,
          {
            studioPunch: Boolean(listEl.querySelector(`[data-hyb-punch="${idx}"]`)?.checked),
            speed: Number(listEl.querySelector(`[data-hyb-spd="${idx}"]`)?.value || 1.0),
            trimStartSec: Number(listEl.querySelector(`[data-hyb-ss="${idx}"]`)?.value || 0),
            trimEndSec: Number(listEl.querySelector(`[data-hyb-se="${idx}"]`)?.value || 0),
          },
          `[data-hyb-audio="${idx}"]`,
        );
      } finally {
        b.disabled = false;
        b.textContent = "✓ Apply & Play";
      }
    });
  });
  listEl.querySelectorAll("[data-hyb-pol-reset]").forEach((b) => {
    b.addEventListener("click", async () => {
      const idx = Number(b.dataset.lineIdx);
      const mid = b.dataset.hybPolReset;
      state.openPolishLineIdx = idx;
      await applyAudioPolish(mid, { resetOriginal: true }, `[data-hyb-audio="${idx}"]`);
    });
  });
}

async function openVoiceRecorderSection() {
  $("proj-audio-mode").value = "voiceover";
  updateVoiceControlsState();
  refreshEstimatedDuration();
  await saveActiveProjectFields();
  $("field-voice-recorder")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

async function refreshStyles() {
  const { styles, aiVideoStyle, paperCutStyle } = await api("/api/styles");
  state.styles = styles;
  state.aiVideoStyle = aiVideoStyle || null;
  state.paperCutStyle = paperCutStyle || null;
  const builderStyles = [
    ...styles,
    ...(aiVideoStyle ? [aiVideoStyle] : []),
    ...(paperCutStyle ? [paperCutStyle] : []),
  ];
  if (!state.selectedStyleId || !builderStyles.some((s) => s.id === state.selectedStyleId)) {
    state.selectedStyleId = builderStyles[0]?.id || null;
  }
  renderStylePicker();
  renderSavedStyleList();
  const activeStyle = builderStyles.find((s) => s.id === state.selectedStyleId);
  if (activeStyle && !state.styleDraftId) {
    inspectSavedStyle(activeStyle, false);
  }
}

function renderStylePicker() {
  const proj = state.projects.find((p) => p.id === state.activeProjectId);
  const selectedId = proj?.styleId || state.styles[0]?.id;
  // Show only the chosen style until the user asks to change it; six big cards were mostly noise.
  const open = state.stylePickerOpenFor === proj?.id;
  $("style-picker").classList.toggle("is-collapsed", !open);
  $("btn-change-style").textContent = open ? "Done" : "Change style";
  $("btn-change-style").setAttribute("aria-expanded", open ? "true" : "false");
  $("style-picker").innerHTML = state.styles
    .map((s) => {
      const p = s.palette || {};
      const sel = s.id === selectedId ? "selected" : "";
      return `
        <div class="style-card ${sel}" data-style-id="${s.id}">
          <div class="style-card-top">
            <strong>${escapeHtml(s.name)}</strong>
            <div class="swatches">
              <span class="swatch" style="background:${p.cardBg || "#efe9dc"}"></span>
              <span class="swatch" style="background:${p.accent || "#ffd400"}"></span>
              <span class="swatch" style="background:${p.cardBorder || "#f26a1b"}"></span>
            </div>
          </div>
          <div class="muted">${escapeHtml(s.description || "")}</div>
          <div style="margin-top:4px;display:flex;justify-content:flex-end;">
            <button type="button" class="link-btn" data-preview-style="${s.id}">Preview ↗</button>
          </div>
        </div>
      `;
    })
    .join("");

  $("style-picker").querySelectorAll("[data-preview-style]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const st = state.styles.find((x) => x.id === btn.dataset.previewStyle);
      if (st) {
        setTab("styles");
        inspectSavedStyle(st, true);
      }
    });
  });

  $("style-picker").querySelectorAll(".style-card").forEach((el) => {
    el.setAttribute("role", "radio");
    el.setAttribute("aria-checked", el.classList.contains("selected") ? "true" : "false");
    makeKeyboardClickable(el);
    el.addEventListener("click", async () => {
      if (!state.activeProjectId) return;
      await api(`/api/projects/${state.activeProjectId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ styleId: el.dataset.styleId }),
      });
      const chosen = el.dataset.styleId;
      const viaKeyboard = document.activeElement === el;
      state.stylePickerOpenFor = null;
      await refreshProjects(state.activeProjectId);
      if (viaKeyboard) $("style-picker").querySelector(`[data-style-id="${CSS.escape(chosen)}"]`)?.focus();
    });
  });
}

function renderSavedStyleList() {
  const builderStyles = [
    ...state.styles,
    ...(state.aiVideoStyle ? [state.aiVideoStyle] : []),
    ...(state.paperCutStyle ? [state.paperCutStyle] : []),
  ];
  $("saved-style-list").innerHTML = builderStyles
    .map(
      (s) => `
      <div class="list-item ${s.id === state.selectedStyleId ? "active" : ""}" data-saved-style="${s.id}">
        <div style="min-width:0">
          <div class="list-item-title">${escapeHtml(s.name)}</div>
          <div class="list-item-sub">${s.category === "ai-video" ? "AI Video Only" : s.category === "paper-cut" ? "Paper-Cut Only" : s.builtin ? "Built-in" : "Custom"} · ${s.pacing?.minShotSec || 1.2}–${s.pacing?.maxShotSec || 3.0}s cuts</div>
        </div>
        ${s.builtin ? "" : `<button class="icon-btn" data-del-style="${s.id}" title="Delete style">✕</button>`}
      </div>
    `,
    )
    .join("");

  $("saved-style-list").querySelectorAll("[data-saved-style]").forEach((el) => {
    makeKeyboardClickable(el);
    el.addEventListener("click", () => {
      const st = builderStyles.find((x) => x.id === el.dataset.savedStyle);
      if (st) inspectSavedStyle(st, true);
    });
  });

  $("saved-style-list").querySelectorAll("[data-del-style]").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      if (!confirmClick(btn)) return;
      await api(`/api/styles/${btn.dataset.delStyle}`, { method: "DELETE" });
      await refreshStyles();
    });
  });
}

function inspectSavedStyle(style, scrollIntoView = false) {
  state.selectedStyleId = style.id;
  renderSavedStyleList();
  showBlueprint(style, true);
  if (scrollIntoView) {
    $("style-live-preview").scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
}

async function refreshProjects(selectId = null) {
  const { projects } = await api("/api/projects");
  state.projects = projects;
  if (state.activeTab !== "styles") {
    const fmt = tabToFormat(state.activeTab);
    const matching = projects.filter((p) => (p.format || "reel") === fmt && projectMatchesPage(p));
    if (selectId && projects.some((p) => p.id === selectId)) {
      state.activeProjectId = selectId;
      state.activeProjectByFormat[fmt] = selectId;
    } else if (matching.length) {
      const remembered = state.activeProjectByFormat[fmt];
      const picked = matching.find((p) => p.id === remembered) || matching[0];
      state.activeProjectId = picked.id;
      state.activeProjectByFormat[fmt] = picked.id;
    } else {
      // Nothing for this format (and page) yet: show the empty state instead of inventing a project.
      state.activeProjectId = null;
    }
  }
  renderProjectList();
  renderActiveProject();
}

function refocusAfterRender(container, attr, value) {
  if (!value) return;
  const el = container.querySelector(`[${attr}="${CSS.escape(value)}"]`);
  if (el) el.focus();
}

function renderProjectList() {
  const focusedPid = document.activeElement?.closest?.("#project-list .list-item")?.dataset.pid;
  const fmt = state.activeTab === "styles" ? "reel" : tabToFormat(state.activeTab);
  const info = FORMAT_INFO[fmt] || FORMAT_INFO.reel;
  $("sidebar-heading").textContent = info.sidebarTitle;
  const filtered = state.projects.filter((p) => (p.format || "reel") === fmt && projectMatchesPage(p));

  $("project-list").innerHTML = filtered
    .map(
      (p) => `
      <div class="list-item ${p.id === state.activeProjectId ? "active" : ""}" data-pid="${p.id}">
        <div style="min-width:0">
          <div class="list-item-title">${escapeHtml(p.title || "Untitled")}</div>
          <div class="list-item-sub">${!state.activePageId && pageById(p.pageId) ? `${escapeHtml(pageById(p.pageId).name)} · ` : ""}${p.format === "ai-video" ? "Low-Poly 3D Studio" : p.format === "paper-cut" ? `Paper-Cut · ${(p.media || []).length} files` : `${(p.media || []).length} files`} · ${String(p.status || "draft").replace(/_/g, " ")}</div>
        </div>
        <button class="icon-btn" data-del-proj="${p.id}" title="Delete">✕</button>
      </div>
    `,
    )
    .join("");

  if (!filtered.length) {
    $("project-list").innerHTML = `<p class="muted">Nothing here yet.</p>`;
  }

  $("project-list").querySelectorAll(".list-item").forEach((el) => {
    makeKeyboardClickable(el);
    el.setAttribute("aria-current", el.classList.contains("active") ? "true" : "false");
    el.addEventListener("click", () => {
      state.activeProjectId = el.dataset.pid;
      state.activeProjectByFormat[fmt] = el.dataset.pid;
      renderProjectList();
      renderActiveProject();
    });
  });

  if (focusedPid && document.activeElement === document.body) refocusAfterRender($("project-list"), "data-pid", state.activeProjectId);

  $("project-list").querySelectorAll("[data-del-proj]").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      if (!confirmClick(btn)) return;
      await api(`/api/projects/${btn.dataset.delProj}`, { method: "DELETE" });
      await refreshProjects();
    });
  });
}

function ensureDurationOption(sec) {
  const sel = $("proj-duration");
  if (!sel || !sec) return;
  const val = String(Math.round(Number(sec)));
  if (!Array.from(sel.options).some((o) => o.value === val)) {
    const opt = document.createElement("option");
    opt.value = val;
    opt.textContent = `${val} seconds (Natural fit)`;
    sel.appendChild(opt);
  }
  sel.value = val;
}

async function refreshEstimatedDuration() {
  const pill = $("duration-est-pill");
  const p = state.projects.find((x) => x.id === state.activeProjectId);
  if (!pill || !p) return;
  const fmt = p.format || "reel";
  if (!["reel", "ai-video", "paper-cut"].includes(fmt)) {
    pill.textContent = "";
    return;
  }
  const audioMode = $("proj-audio-mode")?.value || p.audioMode || "tts";
  if (audioMode === "music" || audioMode === "auto" || audioMode === "talking") {
    pill.textContent = "";
    return;
  }
  try {
    const est = await api(`/api/projects/${p.id}/estimate-duration`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        storyPrompt: $("proj-story")?.value ?? p.storyPrompt ?? "",
        format: fmt,
        castMode: $("proj-character")?.value || "both",
        audioMode,
        lineVoices: p.lineVoices || {},
        targetDurationSec: Number($("proj-duration")?.value) || p.targetDurationSec || 25,
      }),
    });
    pill.style.color = est.exceedsTarget ? "#fbbf24" : "#86efac";
    pill.textContent = est.exceedsTarget
      ? `Natural voice pace: ~${est.naturalDurationSec}s (longer than ${est.targetDurationSec}s — we won't rush it)`
      : `Natural voice pace: ~${est.naturalDurationSec}s (fits ${est.targetDurationSec}s cleanly)`;
  } catch {
    pill.textContent = "";
  }
}

function askDurationChoice(est) {
  return new Promise((resolve) => {
    const modal = $("duration-modal");
    const msg = $("duration-modal-msg");
    const btnExp = $("btn-dur-expand");
    const btnKeep = $("btn-dur-keep");
    const btnCan = $("btn-dur-cancel");
    if (!modal || !msg || !btnExp || !btnKeep || !btnCan) {
      resolve("keep");
      return;
    }
    msg.textContent = `Your voice recordings and AI narration take ~${est.naturalDurationSec}s at a clear, natural pace (above your ${est.targetDurationSec}s target). Expanding Target Length to ${est.suggestedDurationSec}s prevents rushing your explanation.`;
    btnExp.textContent = `Expand to ${est.suggestedDurationSec}s & continue`;
    openModal("duration-modal");

    const cleanup = (choice) => {
      closeModal("duration-modal");
      btnExp.removeEventListener("click", onExp);
      btnKeep.removeEventListener("click", onKeep);
      btnCan.removeEventListener("click", onCan);
      resolve(choice);
    };
    const onExp = () => cleanup("expand");
    const onKeep = () => cleanup("keep");
    const onCan = () => cleanup("cancel");
    btnExp.addEventListener("click", onExp);
    btnKeep.addEventListener("click", onKeep);
    btnCan.addEventListener("click", onCan);
  });
}

// ---- On-video captions: on/off, font, colours, live sample ----
// Keep in step with CAPTION_FONTS in lib/caption-look.mjs.
const CAPTION_FONT_STACKS = {
  montserrat: '"Montserrat", sans-serif',
  impact: 'Impact, "Arial Black", sans-serif',
  "arial-black": '"Arial Black", Arial, sans-serif',
  bahnschrift: 'Bahnschrift, "Arial Narrow", sans-serif',
  "segoe-black": '"Segoe UI Black", "Segoe UI", sans-serif',
  trebuchet: '"Trebuchet MS", sans-serif',
  georgia: 'Georgia, "Times New Roman", serif',
  comic: '"Comic Sans MS", "Comic Sans", cursive',
};

// How each format draws captions when the owner hasn't changed them (mirrors lib/composer.mjs).
function captionDefaults(fmt, style) {
  if (fmt === "ai-video") return { text: "#ffd400", highlight: "#ffd400", outline: "#000000", look: "outline" };
  if (fmt === "paper-cut") return { text: "#ffffff", highlight: "#ffffff", outline: "#231815", look: "outline" };
  const pal = style?.palette || {};
  return {
    text: normalizeHex(pal.primaryText, "#ffffff"),
    highlight: normalizeHex(pal.accent, "#ffd400"),
    outline: normalizeHex(pal.outline, "#000000"),
    look: style?.typography?.captionStyle || "outline",
    tapeBg: normalizeHex(pal.cardBg, "#f2b5ae"),
  };
}

function readCaptionLook() {
  return {
    font: $("cap-font").value,
    text: $("cap-text").value,
    highlight: $("cap-hl").value,
    outline: $("cap-outline").value,
  };
}

function updateCaptionSample() {
  const d = state.capDefaults || captionDefaults("reel", null);
  const look = readCaptionLook();
  const line = $("cap-sample-line");
  const hl = line.querySelector(".cap-sample-hl");
  const o = look.outline;
  const plain = d.look === "dark-strip" || d.look === "pill" || d.look === "tape-top";
  line.style.fontFamily = CAPTION_FONT_STACKS[look.font] || '"Montserrat", sans-serif';
  line.style.color = look.text;
  hl.style.color = state.capFormat === "reel" ? look.highlight : look.text;
  line.style.textShadow = plain
    ? "none"
    : `-2px -2px 0 ${o}, 2px -2px 0 ${o}, -2px 2px 0 ${o}, 2px 2px 0 ${o}, 0 4px 10px rgba(0,0,0,0.7)`;
  line.style.background = d.look === "tape-top" ? d.tapeBg : d.look === "dark-strip" ? "rgba(10,12,18,0.9)" : d.look === "pill" ? "rgba(23,19,14,0.86)" : "transparent";
  line.style.padding = plain ? "6px 14px" : "0";
  line.style.borderRadius = d.look === "pill" ? "999px" : d.look === "dark-strip" ? "8px" : "2px";
  const on = $("cap-on").checked;
  $("cap-controls").classList.toggle("is-off", !on);
  $("cap-off-note").classList.toggle("hidden", on);
}

function renderCaptionControls(p, fmt, style) {
  state.capFormat = fmt;
  state.capDefaults = captionDefaults(fmt, style);
  state.capCustom = !!p.captionLook;
  const look = p.captionLook || { font: "style", ...state.capDefaults };
  $("cap-on").checked = p.captionsOff !== true;
  $("cap-font").value = CAPTION_FONT_STACKS[look.font] ? look.font : "style";
  $("cap-text").value = normalizeHex(look.text, state.capDefaults.text);
  $("cap-hl").value = normalizeHex(look.highlight, state.capDefaults.highlight);
  $("cap-outline").value = normalizeHex(look.outline, state.capDefaults.outline);
  $("cap-hl-chip").classList.toggle("hidden", fmt !== "reel");
  $("cap-reset").classList.toggle("hidden", !state.capCustom);
  updateCaptionSample();
}

function renderActiveProject() {
  const p = state.projects.find((x) => x.id === state.activeProjectId);
  const view = $("view-create");
  if (!p) {
    if (state.activeTab === "styles") return;
    const fmt = tabToFormat(state.activeTab);
    const info = FORMAT_INFO[fmt] || FORMAT_INFO.reel;
    const page = pageById(state.activePageId);
    const noun = info.defaultPrefix.toLowerCase();
    view.classList.add("is-empty");
    $("create-empty-title").textContent = page ? `No ${noun}s for ${page.name} yet` : `No ${noun}s yet`;
    $("create-empty-text").textContent = page
      ? `Start one and it will use ${page.name}'s style, language and caption footer.`
      : "Start one. Its script, clips and voice stay with it until you delete it.";
    $("btn-empty-new").textContent = `Create a${/^[aeiou]/i.test(noun) ? "n" : ""} ${noun}`;
    return;
  }
  view.classList.remove("is-empty");

  const fmt = p.format || "reel";
  const isAiVideo = fmt === "ai-video";
  const isPaperCut = fmt === "paper-cut";
  const isVideoFormat = fmt === "reel" || isAiVideo || isPaperCut;
  const isCarousel = fmt === "carousel";
  const isPost = fmt === "photo-post";
  const info = FORMAT_INFO[fmt] || FORMAT_INFO.reel;

  const activeStyle = isAiVideo
    ? state.aiVideoStyle
    : isPaperCut
      ? state.paperCutStyle
      : state.styles.find((s) => s.id === p.styleId) || state.styles[0];
  const isCharStyle =
    isAiVideo ||
    activeStyle?.mediaMode === "character" ||
    activeStyle?.cards?.variant === "scrapbook-sticker-character";

  $("proj-title").value = p.title || "";
  $("proj-page").value = pageById(p.pageId) ? p.pageId : "";
  if (document.activeElement !== $("proj-caption") && state.captionDirty !== p.id) $("proj-caption").value = p.postCaption || "";
  if (isPaperCut) {
    $("proj-character").value = p.characterOverlay === "lakshay" ? "lakshay" : "none";
  } else {
    $("proj-character").value = p.characterOverlay && p.characterOverlay !== "auto" && p.characterOverlay !== "none" ? p.characterOverlay : "both";
  }
  $("proj-audio-mode").value = p.audioMode || (isAiVideo || isPaperCut ? "tts" : "auto");
  $("proj-language").value = p.language || "english";
  ensureDurationOption(p.targetDurationSec || 25);
  $("proj-slides").value = String(p.slideCount || 4);
  $("proj-day").value = p.dayNumber || "";
  $("proj-stat").value = p.statLabel || "";
  if ($("proj-idea")) $("proj-idea").value = p.storyIdea || "";
  if ($("script-gen-status")) $("script-gen-status").textContent = "";
  $("proj-story").value = p.storyPrompt || "";
  $("proj-status-badge").textContent = (p.status || "draft").replace(/_/g, " ");

  $("card-media-upload").classList.toggle("hidden", isCharStyle);
  $("card-character-stage").classList.toggle("hidden", !isCharStyle || isAiVideo);
  $("card-style-picker").classList.toggle("hidden", isAiVideo || isPaperCut);
  $("field-character").classList.toggle("hidden", !isAiVideo && !isPaperCut);
  if ($("field-character-label")) {
    $("field-character-label").textContent = isPaperCut ? "Character Cutout Stickers" : "Animated Cast";
  }
  const optBoth = $("proj-character").querySelector('option[value="both"]');
  const optCla = $("proj-character").querySelector('option[value="claude"]');
  const optLak = $("proj-character").querySelector('option[value="lakshay"]');
  const optNone = $("proj-character").querySelector('option[value="none"]');
  if (optBoth) optBoth.classList.toggle("hidden", isPaperCut);
  if (optCla) optCla.classList.toggle("hidden", isPaperCut);
  if (optLak) optLak.textContent = isPaperCut ? "Include Lakshay Cutout Sticker" : "Lakshay Only";
  if (optNone) optNone.classList.toggle("hidden", !isPaperCut);

  $("field-audio-mode").classList.toggle("hidden", !isVideoFormat);
  $("field-voice").classList.toggle("hidden", !isPaperCut && fmt !== "reel");
  $("field-paper-theme").classList.toggle("hidden", !isPaperCut);
  $("field-paper-layout").classList.toggle("hidden", !isPaperCut);
  if ($("proj-voice")) {
    $("proj-voice").value = p.voiceId || "am_michael";
  }
  if ($("proj-voice-lakshay")) {
    $("proj-voice-lakshay").value = p.voiceLakshay || "am_michael";
  }
  if ($("proj-voice-claude")) {
    $("proj-voice-claude").value = p.voiceClaude || "bm_george";
  }
  if ($("proj-voice-ann")) {
    $("proj-voice-ann").value = p.voiceAnnouncement || "af_nova";
  }
  if ($("proj-paper-theme")) {
    $("proj-paper-theme").value = p.paperTheme || "builder-kraft";
  }
  if ($("proj-paper-layout")) {
    $("proj-paper-layout").value = p.paperLayout || "auto-mix";
  }
  if (p.paperColors) {
    if ($("pc-color-bg") && p.paperColors.bg) $("pc-color-bg").value = p.paperColors.bg;
    if ($("pc-color-card") && p.paperColors.card) $("pc-color-card").value = p.paperColors.card;
    if ($("pc-color-accent") && p.paperColors.accent) $("pc-color-accent").value = p.paperColors.accent;
    if ($("pc-color-text") && p.paperColors.text) $("pc-color-text").value = p.paperColors.text;
  }
  $("field-paper-colors").classList.toggle("hidden", !isPaperCut || ($("proj-paper-theme")?.value !== "custom"));
  $("field-duration").classList.toggle("hidden", !isVideoFormat);
  $("field-captions").classList.toggle("hidden", !isVideoFormat);
  renderCaptionControls(p, fmt, activeStyle);
  $("field-slides").classList.toggle("hidden", !isCarousel);
  $("field-day").classList.toggle("hidden", isAiVideo || isPaperCut);
  $("field-stat").classList.toggle("hidden", isAiVideo || isPaperCut);
  $("wrap-input-vo").classList.toggle("hidden", !isVideoFormat);
  $("wrap-input-music").classList.toggle("hidden", !isVideoFormat);
  $("media-card-heading").textContent = isPaperCut ? "Optional media & voiceover" : isVideoFormat ? "Clips & photos" : "Photos";
  $("btn-open-recorder-1").classList.toggle("hidden", !isVideoFormat);
  $("btn-revise-draft").classList.toggle("hidden", !isVideoFormat);
  $("field-extras").classList.toggle("hidden", isAiVideo || isPaperCut);
  $("dropzone-title").innerHTML = isPaperCut
    ? "<strong>Optional:</strong> drop a voiceover, music, or 1–4 photos/clips to include as scrapbook frames — or skip straight to your script below"
    : isVideoFormat
      ? "<strong>Drag &amp; drop</strong> your video clips, pictures, voiceover, or music here"
      : "<strong>Drag &amp; drop</strong> your pictures or video clips here";
  $("story-label").textContent = info.storyLabel;
  $("proj-story").placeholder = isAiVideo
    ? "Format tip — put scenes in [brackets] and spoken lines after Speaker:\n[Lakshay at desk, frustrated]\nLakshay: i run six AI agents at once.\n[Claude floats beside him, deadpan]\nClaude: six employees. zero of them can tap your shoulder."
    : isPaperCut
      ? "Write your voiceover story in plain sentences (no photos needed!):\nYes, I filmed this four times, and yes, I'm still overthinking my voice. Zero niche, just vibes and a full camera roll. If one post helps someone today, that's a win."
      : "Describe the vibe, key moments, or hook idea in plain English...";
  $("options-card-heading").textContent = isAiVideo ? "Story & script" : isPaperCut ? "Script, voice & look" : "Script & options";
  $("phone-frame").classList.toggle("is-portrait-45", !isVideoFormat);
  $("empty-preview").innerHTML = `<p>Click <strong>${escapeHtml(info.actionBtn)}</strong> to ${
    isVideoFormat ? "check 4 key frames here before anything renders." : isCarousel ? "see your slides here (4:5)." : "see your post here (4:5)."
  }</p>`;
  $("btn-generate-draft").textContent = info.actionBtn;
  autoResizeStoryBox();
  autoResizeReviseBox();

  const autoOpt = $("proj-audio-mode").querySelector('option[value="auto"]');
  const talkOpt = $("proj-audio-mode").querySelector('option[value="talking"]');
  const ttsOpt = $("proj-audio-mode").querySelector('option[value="tts"]');
  const hybOpt = $("proj-audio-mode").querySelector('option[value="hybrid"]');
  const musicOpt = $("proj-audio-mode").querySelector('option[value="music"]');
  if (hybOpt) hybOpt.classList.toggle("hidden", !isVideoFormat);
  if (isAiVideo) {
    if (autoOpt) autoOpt.classList.add("hidden");
    if (talkOpt) talkOpt.classList.add("hidden");
    if (ttsOpt) ttsOpt.textContent = "Character AI Voices (Lakshay + Claude + Announcement)";
    if (musicOpt) musicOpt.textContent = "Captions + SFX only (no voice)";
    if (!["tts", "hybrid", "voiceover", "music"].includes($("proj-audio-mode").value)) {
      $("proj-audio-mode").value = "tts";
    }
  } else if (isPaperCut) {
    if (autoOpt) autoOpt.classList.add("hidden");
    if (talkOpt) talkOpt.classList.add("hidden");
    if (ttsOpt) ttsOpt.textContent = "Automated Narrator Voiceover (TTS)";
    if (musicOpt) musicOpt.textContent = "Music + kinetic paper text only (no voice)";
    if (!["tts", "hybrid", "voiceover", "music"].includes($("proj-audio-mode").value)) {
      $("proj-audio-mode").value = "tts";
    }
  } else {
    if (autoOpt) autoOpt.classList.remove("hidden");
    if (talkOpt) talkOpt.classList.remove("hidden");
    if (ttsOpt) ttsOpt.textContent = "Generate AI voiceover automatically";
    if (musicOpt) musicOpt.textContent = "Music + text cards (no speaking)";
  }
  updateVoiceControlsState();
  refreshEstimatedDuration();

  $("ai-voice-profiles").classList.toggle("hidden", !isAiVideo);

  if (isCharStyle) {
    const chars = activeStyle?.characters || [];
    const cast = isAiVideo ? $("proj-character").value : "lakshay";
    const visibleChars = chars.filter((c) => {
      if (cast === "lakshay") return c.name.startsWith("lakshay");
      if (cast === "claude") return c.name.startsWith("claude");
      return true;
    });
    $("char-stage-heading").textContent = isAiVideo ? "Characters · low-poly 3D studio" : "Character · scrapbook (no live photos)";
    $("char-stage-desc").textContent = isAiVideo
      ? "Animated Lakshay & Claude characters in a dark navy low-poly 3D studio — kept completely separate from your live photos and saved styles."
      : "Uses only your animated character from the Gemini Pack on patterned scrapbook paper — zero live photos mixed in.";
    $("char-audio-actions").classList.toggle("hidden", !isVideoFormat);
    $("char-roster-grid").innerHTML = visibleChars
      .slice(0, 14)
      .map((c) => `<div class="char-thumb"><img src="${c.url}" alt="${escapeHtml(c.name)}" /><span>${escapeHtml(c.name)}</span></div>`)
      .join("");

    const audioItems = (p.media || []).filter((m) => m.role === "voiceover" || m.role === "music");
    $("char-media-grid").innerHTML = audioItems
      .map(
        (m) => `
      <div class="media-tile">
        <div class="media-thumb">
          <span class="muted">${m.role === "music" ? "♪ Music" : "🎙 Voiceover"}</span>
          <span class="media-role-badge">${escapeHtml(m.role)} ${m.duration ? `${m.duration.toFixed(1)}s` : ""}</span>
        </div>
        <div class="media-info">
          <span class="media-name" title="${escapeHtml(m.filename)}">${escapeHtml(m.filename)}</span>
          <button class="icon-btn" data-del-media="${m.id}" title="Remove">✕</button>
        </div>
      </div>`,
      )
      .join("");
    $("char-media-grid").querySelectorAll("[data-del-media]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!confirmClick(btn, "Remove?")) return;
        await api(`/api/projects/${p.id}/media/${btn.dataset.delMedia}`, { method: "DELETE" });
        await refreshProjects(p.id);
      });
    });
  }

  // Talking clip audio option only applies when live video clips are uploaded
  const talkingOpt = $("proj-audio-mode").querySelector('option[value="talking"]');
  if (talkingOpt) talkingOpt.disabled = isCharStyle;

  renderStylePicker();

  $("media-grid").innerHTML = (p.media || [])
    .filter((m) => m.role !== "line_vo")
    .map(
      (m) => `
      <div class="media-tile">
        <div class="media-thumb">
          ${
            m.thumbUrl
              ? `<img src="${m.thumbUrl}" alt="" />`
              : `<span class="muted">${m.role === "music" ? "♪ Music" : "🎙 Voice"}</span>`
          }
          <span class="media-role-badge">${escapeHtml(m.role)} ${m.duration ? `${m.duration.toFixed(1)}s` : ""}</span>
        </div>
        <div class="media-info">
          <span class="media-name" title="${escapeHtml(m.filename)}">${escapeHtml(m.filename)}</span>
          <button class="icon-btn" data-del-media="${m.id}" title="Remove">✕</button>
        </div>
      </div>
    `,
    )
    .join("");

  $("media-grid").querySelectorAll("[data-del-media]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!confirmClick(btn, "Remove?")) return;
      await api(`/api/projects/${p.id}/media/${btn.dataset.delMedia}`, { method: "DELETE" });
      await refreshProjects(p.id);
    });
  });

  const frames = p.previewFrames || [];
  if (frames.length) {
    $("frames-gate").classList.remove("hidden");
    $("frames-gate-note").textContent = isVideoFormat
      ? "Check these 4 key frames. Happy? Render the draft video."
      : `Generated ${frames.length} ${isPost ? "photo post" : "carousel slide(s)"} (4:5 portrait):`;
    $("frames-grid").innerHTML = frames
      .map(
        (f) => `
        <div class="frame-card">
          <img src="${f.url}" alt="${escapeHtml(f.label)}" style="aspect-ratio:${isVideoFormat ? "9 / 16" : "4 / 5"}" />
          <div class="frame-cap">
            <span>${escapeHtml(f.label)}</span>
            <span>${isVideoFormat ? `${Number(f.timeSec).toFixed(1)}s` : "PNG"}</span>
          </div>
        </div>
      `,
      )
      .join("");
    $("confirm-bar").classList.toggle("hidden", !isVideoFormat);
    const slideDl = $("slide-downloads");
    if (!isVideoFormat) {
      slideDl.classList.remove("hidden");
      slideDl.innerHTML = frames
        .map(
          (f, i) =>
            `<a class="btn btn-sm btn-accent" href="${f.url}${f.url.includes("?") ? "&" : "?"}download=1" download="${escapeHtml(downloadBaseName(p))}-${frames.length === 1 ? "post" : `slide-${i + 1}`}.png">⬇ ${frames.length === 1 ? "Post" : `Slide ${i + 1}`}</a>`,
        )
        .join("");
    } else {
      slideDl.classList.add("hidden");
      slideDl.innerHTML = "";
    }
    $("revise-box").classList.remove("hidden");
    $("export-actions").classList.toggle("hidden", !isVideoFormat);
    $("card-post-actions").classList.remove("hidden");
  } else {
    $("frames-gate").classList.add("hidden");
    $("frames-grid").innerHTML = "";
  }

  const videoSrc = isVideoFormat
    ? (p.status === "exported" ? p.finalUrl || p.draftUrl : p.draftUrl || p.finalUrl)
    : null;
  if (videoSrc) {
    $("phone-frame").classList.remove("hidden");
    $("empty-preview").classList.add("hidden");
    $("preview-video").classList.remove("hidden");
    if ($("preview-video").getAttribute("src") !== videoSrc) {
      $("preview-video").src = videoSrc;
    }
    $("revise-box").classList.remove("hidden");
    $("export-actions").classList.remove("hidden");
    $("card-post-actions").classList.remove("hidden");
    $("dl-video").classList.remove("hidden");
    $("dl-video").href = `${videoSrc}${videoSrc.includes("?") ? "&" : "?"}download=1`;
    $("dl-video").download = `${downloadBaseName(p)}.mp4`;
    $("dl-cover").download = `${downloadBaseName(p)}-cover.png`;
    if (p.coverUrl) {
      $("dl-cover").classList.remove("hidden");
      $("dl-cover").href = `${p.coverUrl}${p.coverUrl.includes("?") ? "&" : "?"}download=1`;
    } else {
      $("dl-cover").classList.add("hidden");
    }
  } else {
    $("phone-frame").classList.toggle("hidden", frames.length > 0);
    $("empty-preview").classList.remove("hidden");
    $("preview-video").classList.add("hidden");
    if (!frames.length) {
      $("revise-box").classList.add("hidden");
      $("export-actions").classList.add("hidden");
      $("card-post-actions").classList.add("hidden");
    } else {
      $("dl-video").classList.add("hidden");
      $("dl-cover").classList.add("hidden");
    }
  }

  // Exactly one solid (primary) button per stage: frames → draft → final → download.
  const hasFrames = frames.length > 0;
  // A fresh frame preview (status frames_ready) supersedes any older video until it is re-rendered.
  const framesAreNewer = p.status === "frames_ready";
  const hasVideo = Boolean(videoSrc) && !framesAreNewer;
  const isFinal = p.status === "exported" && Boolean(p.finalUrl);
  const emphasize = (el, on) => {
    if (!el) return;
    el.classList.remove("btn-accent");
    el.classList.toggle("btn-primary", on);
    el.classList.toggle("btn-ghost", !on);
  };
  emphasize($("btn-generate-draft"), !hasFrames);
  emphasize($("btn-confirm-render"), hasFrames && !hasVideo);
  emphasize($("btn-export-final"), hasVideo && !isFinal);
  emphasize($("dl-video"), isFinal);
  $("btn-confirm-render").textContent = hasVideo ? "Re-render draft from frames" : "Looks good — render draft video";
  if (framesAreNewer && videoSrc) {
    $("frames-gate-note").textContent = "New frames are ready. The video below is the previous version until you render again.";
  }
  $("btn-export-final").textContent = isFinal ? "Re-render final HD + cover" : "Render final HD + cover";
  $("btn-generate-draft").textContent = hasFrames && isVideoFormat ? "Re-run frame preview" : info.actionBtn;

  // Once a video exists, fold the frames away so the video and downloads stay in view.
  const gate = $("frames-gate");
  const foldFrames = hasFrames && hasVideo && isVideoFormat && state.framesOpenFor !== p.id;
  gate.classList.toggle("is-collapsed", foldFrames);
  $("btn-toggle-frames").classList.toggle("hidden", !(hasFrames && hasVideo && isVideoFormat));
  $("btn-toggle-frames").textContent = foldFrames ? "Show the 4 key frames" : "Hide key frames";
  $("btn-toggle-frames").setAttribute("aria-expanded", foldFrames ? "false" : "true");

  // Discard: available whenever something has been generated. Script, clips and voice takes are kept.
  const hasOutput = hasFrames || Boolean(videoSrc) || (p.outputSlides || []).length > 0;
  $("discard-row").classList.toggle("hidden", !hasOutput);
  $("caption-box").classList.toggle("hidden", !hasOutput);
  if (hasOutput) $("card-post-actions").classList.remove("hidden");

  renderProjectJobPanel();
  applyProjectBusyState();
}

async function discardActiveVersion({ rebuild = false } = {}) {
  const pid = state.activeProjectId;
  if (!pid || isProjectBusy(pid)) return;
  // Release the video file first; Windows won't delete a file the player still has open.
  const vid = $("preview-video");
  vid.pause();
  vid.removeAttribute("src");
  vid.load();
  try {
    const { project, failed } = await api(`/api/projects/${pid}/discard`, { method: "POST" });
    const idx = state.projects.findIndex((x) => x.id === pid);
    if (idx !== -1 && project) state.projects[idx] = { ...state.projects[idx], ...project };
    state.framesOpenFor = null;
    renderProjectList();
    renderActiveProject();
    if (failed?.length) notify("Discarded. A few files were in use and will be replaced on the next build.", "info");
    else if (!rebuild) notify("Version discarded. Your script, clips and voice takes are kept.", "ok");
    if (rebuild) await runProjectAction("preview-frames");
  } catch (err) {
    notify(/404|not found/i.test(err.message) && !/project/i.test(err.message)
      ? "Restart Reel Studio (start.bat) to use Discard."
      : err.message, "error");
    renderActiveProject();
  }
}

async function saveActiveProjectFields() {
  const p = state.projects.find((x) => x.id === state.activeProjectId);
  if (!p) return;
  const sentCaption = $("proj-caption").value;
  const fmt = p.format || "reel";
  const { project: saved } = await api(`/api/projects/${p.id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      title: $("proj-title").value.trim() || `Untitled ${FORMAT_INFO[fmt]?.defaultPrefix || "Reel"}`,
      pageId: $("proj-page").value,
      // Send the caption only when the owner edited it, so a caption the app just filled in is never overwritten.
      ...(state.captionDirty === p.id ? { postCaption: sentCaption } : {}),
      format: fmt,
      characterOverlay: fmt === "ai-video" || fmt === "paper-cut" ? $("proj-character").value : "auto",
      audioMode: $("proj-audio-mode").value,
      voiceId: fmt === "paper-cut" || fmt === "reel" ? $("proj-voice").value : p.voiceId || "",
      voiceLakshay: fmt === "ai-video" ? $("proj-voice-lakshay").value : p.voiceLakshay || "",
      voiceClaude: fmt === "ai-video" ? $("proj-voice-claude").value : p.voiceClaude || "",
      voiceAnnouncement: fmt === "ai-video" ? $("proj-voice-ann").value : p.voiceAnnouncement || "",
      paperTheme: fmt === "paper-cut" ? $("proj-paper-theme").value : p.paperTheme || "",
      paperLayout: fmt === "paper-cut" ? $("proj-paper-layout").value : p.paperLayout || "",
      paperColors:
        fmt === "paper-cut"
          ? {
              bg: $("pc-color-bg").value,
              card: $("pc-color-card").value,
              accent: $("pc-color-accent").value,
              text: $("pc-color-text").value,
            }
          : p.paperColors || null,
      language: $("proj-language").value,
      captionsOff: !$("cap-on").checked,
      captionLook: state.capCustom ? readCaptionLook() : null,
      targetDurationSec: Number($("proj-duration").value) || 25,
      slideCount: Number($("proj-slides").value) || 4,
      dayNumber: $("proj-day").value.trim(),
      statLabel: $("proj-stat").value.trim(),
      storyIdea: $("proj-idea")?.value.trim() || "",
      storyPrompt: $("proj-story").value.trim(),
    }),
  });
  // Clean again only if nothing was typed while this save was in flight.
  if (state.captionDirty === p.id && $("proj-caption").value === sentCaption) state.captionDirty = null;
  // Keep the in-memory copy current; otherwise switching away and back shows (and later re-saves) stale values.
  if (saved) {
    const idx = state.projects.findIndex((x) => x.id === saved.id);
    if (idx !== -1) state.projects[idx] = { ...state.projects[idx], ...saved };
  }
}

async function uploadProjectFiles(files, role = "auto", { replace = false } = {}) {
  if (!files?.length || !state.activeProjectId) return;
  for (const file of files) {
    const shouldReplace = replace || role === "voiceover";
    const url = `/api/projects/${state.activeProjectId}/upload?filename=${encodeURIComponent(file.name)}&role=${encodeURIComponent(role)}${shouldReplace ? "&replace=1" : ""}`;
    await api(url, { method: "PUT", body: file });
  }
  await refreshProjects(state.activeProjectId);
}

// Style-builder and voice-clone jobs: one poller per panel, so they never cancel each other or a render.
const panelPolls = {};
function pollJob(jobId, { panelId, stageId, pctId, fillId, logId, onDone, onError }) {
  if (panelPolls[panelId]) clearInterval(panelPolls[panelId]);
  $(panelId).classList.remove("hidden", "is-error");

  const tick = async () => {
    try {
      let job;
      try {
        job = await api(`/api/jobs/${jobId}`);
      } catch (err) {
        if (!/job not found/i.test(err.message)) throw err;
        job = { status: "error", error: "Reel Studio was restarted while this was running. Please run it again.", logs: [] };
      }
      $(stageId).textContent = job.stage || job.status;
      $(pctId).textContent = `${job.progress || 0}%`;
      $(fillId).style.width = `${job.progress || 0}%`;
      $(logId).textContent = (job.logs || []).join("\n");
      $(logId).scrollTop = $(logId).scrollHeight;

      if (job.status === "done" || job.status === "error") {
        clearInterval(panelPolls[panelId]);
        delete panelPolls[panelId];
        if (job.status === "error") {
          $(panelId).classList.add("is-error");
          $(stageId).textContent = `Failed: ${job.error}`;
          notify(`Failed: ${job.error}`);
          if (onError) await onError(job);
        } else {
          $(panelId).classList.add("hidden");
          // e.g. only part of a change request could be applied offline
          if (job.result?.warning) notify(job.result.warning);
          if (onDone) await onDone(job.result);
        }
      }
    } catch {
      // retry next tick
    }
  };
  tick();
  panelPolls[panelId] = setInterval(tick, 1100);
}

// Render/preview jobs are tracked per project: progress shows only on the project it belongs to,
// its buttons stay disabled until it finishes, and finishing never switches the user to another project.
const projectJobs = {};
const PROJECT_ACTION_BUTTONS = ["btn-generate-draft", "btn-confirm-render", "btn-revise", "btn-revise-draft", "btn-export-final", "btn-discard", "btn-discard-rebuild"];

function isProjectBusy(pid) {
  const j = projectJobs[pid];
  return Boolean(j && (j.status === "queued" || j.status === "running" || j.status === "starting"));
}

function applyProjectBusyState() {
  const busy = isProjectBusy(state.activeProjectId);
  PROJECT_ACTION_BUTTONS.forEach((id) => {
    if ($(id)) $(id).disabled = busy;
  });
}

function renderProjectJobPanel() {
  const j = projectJobs[state.activeProjectId];
  const panel = $("job-panel");
  if (!j) {
    panel.classList.add("hidden");
    return;
  }
  panel.classList.remove("hidden");
  panel.classList.toggle("is-error", j.status === "error");
  $("job-stage").textContent = j.status === "error" ? `Failed: ${j.error || "unknown error"}` : j.stage || "Waiting in queue…";
  $("job-pct").textContent = `${j.progress || 0}%`;
  $("job-progress-fill").style.width = `${j.progress || 0}%`;
  panel.querySelector(".progress-track")?.setAttribute("aria-valuenow", String(j.progress || 0));
  $("job-log").textContent = (j.logs || []).join("\n");
  $("job-log").scrollTop = $("job-log").scrollHeight;
}

function trackProjectJob(pid, jobId) {
  projectJobs[pid] = { status: "starting", progress: 0, stage: "Waiting in queue…", logs: [] };
  applyProjectBusyState();
  renderProjectJobPanel();
  const timer = setInterval(async () => {
    let job;
    try {
      job = await api(`/api/jobs/${jobId}`);
    } catch (err) {
      if (!/job not found/i.test(err.message)) return; // network hiccup: retry next tick
      job = { status: "error", error: "Reel Studio was restarted while this was running. Please run it again.", progress: 0, logs: [] };
    }
    projectJobs[pid] = job;
    if (pid === state.activeProjectId) renderProjectJobPanel();
    if (job.status === "done" || job.status === "error") {
      clearInterval(timer);
      const title = state.projects.find((x) => x.id === pid)?.title || "project";
      if (job.status === "error") {
        notify(`"${title}" failed: ${job.error}`);
      } else {
        delete projectJobs[pid];
        if (pid !== state.activeProjectId) notify(`"${title}" is ready.`, "ok");
      }
      // Save whatever is being typed first, so the refresh below can't overwrite it.
      const typing = document.activeElement?.closest?.("#view-create .editor-col");
      if (typing && pid === state.activeProjectId) await saveActiveProjectFields().catch(() => {});
      await refreshProjects(state.activeProjectId);
    }
  }, 1100);
}

async function runProjectAction(action, body = {}) {
  if (isProjectBusy(state.activeProjectId)) return;
  await saveActiveProjectFields();
  const pid = state.activeProjectId;
  const proj = state.projects.find((x) => x.id === pid);
  const fmt = proj?.format || "reel";
  const audioMode = $("proj-audio-mode")?.value || proj?.audioMode || "tts";
  if (action === "preview-frames" && ["reel", "ai-video", "paper-cut"].includes(fmt) && ["tts", "hybrid", "voiceover"].includes(audioMode)) {
    try {
      const est = await api(`/api/projects/${pid}/estimate-duration`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          storyPrompt: $("proj-story")?.value ?? proj?.storyPrompt ?? "",
          format: fmt,
          castMode: $("proj-character")?.value || "both",
          audioMode,
          lineVoices: proj?.lineVoices || {},
          targetDurationSec: Number($("proj-duration")?.value) || 25,
        }),
      });
      if (est.exceedsTarget) {
        const choice = await askDurationChoice(est);
        if (choice === "cancel") return;
        if (choice === "expand") {
          ensureDurationOption(est.suggestedDurationSec);
          await saveActiveProjectFields();
          await refreshEstimatedDuration();
        }
      }
    } catch {
      // proceed normally if check unavailable
    }
  }
  if (action === "render" || action === "revise-draft" || action === "export") {
    const vid = $("preview-video");
    if (vid) {
      vid.pause();
      vid.removeAttribute("src");
      vid.load();
    }
  }
  if (isProjectBusy(pid)) return;
  projectJobs[pid] = { status: "starting", progress: 0, stage: "Sending…", logs: [] };
  applyProjectBusyState();
  renderProjectJobPanel();
  try {
    const { jobId } = await api(`/api/projects/${pid}/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    trackProjectJob(pid, jobId);
  } catch (err) {
    delete projectJobs[pid];
    applyProjectBusyState();
    renderProjectJobPanel();
    notify(`Could not start: ${err.message}`);
    await refreshProjects(state.activeProjectId);
  }
}

/* --- STYLE BUILDER --- */

async function ensureStyleDraft() {
  if (state.styleDraftId) return state.styleDraftId;
  const { draftId } = await api("/api/styles/draft", { method: "POST" });
  state.styleDraftId = draftId;
  return draftId;
}

async function uploadStyleFiles(files, kind) {
  if (!files?.length) return;
  const draftId = await ensureStyleDraft();
  const listEl = $(kind === "material" ? "ref-materials-list" : "ref-reels-list");
  for (const file of files) {
    await api(
      `/api/styles/draft/${draftId}/upload?kind=${encodeURIComponent(kind)}&filename=${encodeURIComponent(file.name)}`,
      { method: "PUT", body: file },
    );
    const li = document.createElement("li");
    li.textContent = file.name;
    listEl.appendChild(li);
  }
}

function showBlueprint(style, isSaved = false) {
  state.blueprint = { ...style, isInspectingSaved: isSaved };
  $("style-blueprint-card").classList.remove("hidden");
  $("bp-heading").textContent = isSaved
    ? `${style.name}${style.builtin ? " (built-in)" : ""}`
    : "Review & save new style";
  $("btn-save-style").textContent = isSaved
    ? style.builtin
      ? "Save as custom copy"
      : "Update saved style"
    : "Save style to library";
  // A fresh analysis is the thing to save (primary); inspecting a saved style is browsing (secondary).
  $("btn-save-style").classList.toggle("btn-primary", !isSaved);
  $("btn-save-style").classList.toggle("btn-accent", isSaved);
  $("bp-desc").value = style.description || "";
  $("bp-accent").value = normalizeHex(style.palette?.accent, "#ffd400");
  $("bp-card-bg").value = normalizeHex(style.palette?.cardBg, "#efe9dc");
  $("bp-card-text").value = normalizeHex(style.palette?.cardText, "#17130e");
  $("bp-card-border").value = normalizeHex(style.palette?.cardBorder, "#f26a1b");
  $("bp-caption-style").value = style.typography?.captionStyle || "outline";
  $("bp-card-variant").value = style.cards?.variant || "paper-grid";
  $("bp-min-shot").value = style.pacing?.minShotSec || 1.2;
  $("bp-max-shot").value = style.pacing?.maxShotSec || 3.0;
  $("bp-rules-wrap").innerHTML = (style.rules || [])
    .map((r) => `<span class="rule-chip">${escapeHtml(r)}</span>`)
    .join("");
  const chars = style.characters || [];
  if (chars.length) {
    $("bp-chars-wrap").classList.remove("hidden");
    $("bp-chars-wrap").innerHTML = chars
      .map((c) => `<div class="char-thumb"><img src="${c.url}" alt="${escapeHtml(c.name)}" /><span>${escapeHtml(c.name)}</span></div>`)
      .join("");
  } else {
    $("bp-chars-wrap").classList.add("hidden");
    $("bp-chars-wrap").innerHTML = "";
  }
  updateMockStylePreview();
}

function updateMockStylePreview() {
  const accent = $("bp-accent").value;
  const bg = $("bp-card-bg").value;
  const txt = $("bp-card-text").value;
  const border = $("bp-card-border").value;
  const variant = $("bp-card-variant").value;
  const capStyle = $("bp-caption-style").value;
  const minShot = $("bp-min-shot").value || "1.2";
  const maxShot = $("bp-max-shot").value || "3.0";

  const isScrapPhoto = variant === "scrapbook-sticker";
  const isScrapChar = variant === "scrapbook-sticker-character";
  const isG3d = variant === "gemini-pack-3d";
  const phone = $("style-live-preview");
  phone.classList.toggle("is-scrapbook", isScrapPhoto);
  phone.classList.toggle("is-scrapbook-char", isScrapChar);
  phone.classList.toggle("is-g3d", isG3d);

  $("preview-toggle-wrap").classList.remove("hidden");
  $("mock-studio-bg").classList.toggle("hidden", !isG3d);

  const chars = state.blueprint?.characters || [];
  const charImg = $("mock-char-img");
  const charImg2 = $("mock-char-img-2");
  if (isG3d && chars.length) {
    const lak = chars.find((c) => c.name === "lakshay-3q") || chars.find((c) => c.name.startsWith("lakshay")) || chars[0];
    const cla = chars.find((c) => c.name === "claude-3q") || chars.find((c) => c.name.startsWith("claude"));
    charImg.src = lak.url;
    charImg.classList.remove("hidden");
    if (cla) {
      charImg2.src = cla.url;
      charImg2.classList.remove("hidden");
    } else {
      charImg2.classList.add("hidden");
    }
  } else if (isScrapChar && chars.length) {
    const preferred = chars.find((c) => /3q|wave|front|normal/.test(c.name)) || chars[0];
    charImg.src = preferred.url;
    charImg.classList.remove("hidden");
    charImg2.classList.add("hidden");
  } else {
    charImg.classList.add("hidden");
    charImg2.classList.add("hidden");
  }

  const card = $("mock-card");
  card.classList.remove("is-paper-grid");
  card.style.backdropFilter = "none";
  card.style.borderRadius = "4px";
  card.style.boxShadow = "6px 8px 0 rgba(0,0,0,0.35)";
  card.style.textAlign = "left";
  $("mock-kicker").style.background = "transparent";
  $("mock-kicker").style.display = "block";
  $("mock-kicker").style.padding = "0";
  $("mock-title").style.color = "";
  $("mock-title").style.textShadow = "none";

  $("mock-kicker").textContent = isG3d ? "" : "DAY 14 · TRAINING";
  $("mock-title").innerHTML = isG3d
    ? 'SIX <span id="mock-hl">AGENTS</span>'
    : 'BACK IN THE GYM <span id="mock-hl">DAY 14</span>';

  if (isG3d) {
    card.style.background = "transparent";
    card.style.border = "none";
    card.style.boxShadow = "none";
    card.style.textAlign = "center";
    $("mock-kicker").style.display = "none";
    $("mock-title").style.color = "#FFFFFF";
    $("mock-title").style.textShadow = "-2px -2px 0 #091322, 2px -2px 0 #091322, -2px 2px 0 #091322, 2px 2px 0 #091322, 0 6px 12px rgba(0,0,0,0.6)";
    $("mock-hl").style.background = "transparent";
    $("mock-hl").style.color = "#FFD400";
    $("mock-caption").innerHTML = '<span>i run</span> <span id="mock-cap-hl">six AI</span> <span>agents</span>';
  } else if (isScrapPhoto || isScrapChar) {
    card.style.background = "transparent";
    card.style.border = "none";
    card.style.boxShadow = "none";
    card.style.textAlign = "center";
    $("mock-kicker").style.display = "inline-block";
    $("mock-kicker").style.background = bg;
    $("mock-kicker").style.color = txt;
    $("mock-kicker").style.padding = "4px 12px";
    $("mock-kicker").style.boxShadow = "0 4px 10px rgba(0,0,0,0.14)";
    $("mock-title").style.color = accent;
    $("mock-title").style.textShadow = "-2px -2px 0 #fff, 2px -2px 0 #fff, -2px 2px 0 #fff, 2px 2px 0 #fff, 0 4px 8px rgba(0,0,0,0.22)";
    $("mock-hl").style.background = "transparent";
    $("mock-hl").style.color = accent;
  } else if (variant === "dark-glass") {
    card.style.background = "rgba(10,18,32,0.82)";
    card.style.color = "#ffffff";
    card.style.border = `2px solid ${accent}`;
    card.style.borderRadius = "14px";
    card.style.backdropFilter = "blur(10px)";
    card.style.boxShadow = "0 12px 28px rgba(0,0,0,0.5)";
    $("mock-hl").style.background = accent;
    $("mock-hl").style.color = "#111318";
  } else if (variant === "bold-minimal") {
    card.style.background = "rgba(0,0,0,0.7)";
    card.style.color = "#ffffff";
    card.style.border = "none";
    card.style.borderLeft = `6px solid ${accent}`;
    $("mock-hl").style.background = accent;
    $("mock-hl").style.color = "#111318";
  } else {
    if (variant === "paper-grid") card.classList.add("is-paper-grid");
    card.style.background = bg;
    card.style.color = txt;
    card.style.border = `2px solid ${border}`;
    $("mock-hl").style.background = accent;
    $("mock-hl").style.color = "#111318";
  }

  $("mock-cap-hl").style.color = isG3d ? "#FFD400" : accent;
  const cap = $("mock-caption");
  cap.style.textShadow = "none";
  cap.style.color = isG3d ? "#FFD400" : "#ffffff";
  if (capStyle === "tape-top") {
    cap.style.background = bg;
    cap.style.color = txt;
    cap.style.padding = "6px 14px";
    cap.style.borderRadius = "3px";
    cap.style.border = "none";
    cap.style.boxShadow = "0 4px 12px rgba(0,0,0,0.18)";
  } else if (capStyle === "dark-strip") {
    cap.style.background = "rgba(10,12,18,0.92)";
    cap.style.padding = "8px 14px";
    cap.style.borderRadius = "10px";
    cap.style.border = "1px solid rgba(255,255,255,0.14)";
    cap.style.boxShadow = "none";
  } else if (capStyle === "pill") {
    cap.style.background = "rgba(23,19,14,0.88)";
    cap.style.padding = "8px 16px";
    cap.style.borderRadius = "999px";
    cap.style.border = "none";
    cap.style.boxShadow = "none";
  } else {
    cap.style.background = "transparent";
    cap.style.padding = "0";
    cap.style.border = "none";
    cap.style.boxShadow = "none";
    cap.style.textShadow =
      capStyle === "outline"
        ? "-2px -2px 0 #000, 2px -2px 0 #000, -2px 2px 0 #000, 2px 2px 0 #000, 0 4px 10px rgba(0,0,0,0.8)"
        : "0 3px 10px rgba(0,0,0,0.85)";
  }

  const labelName = state.blueprint?.name || $("style-name-input").value || "Style";
  $("mock-meta").textContent = `${labelName} · Cuts ${minShot}–${maxShot}s · Captions: ${capStyle} · Cards: ${variant}`;
}

function autoResizeStoryBox() {
  const el = $("proj-story");
  if (!el) return;
  el.style.height = "auto";
  const maxPx = Math.max(140, Math.round(window.innerHeight * 0.22));
  const nextPx = Math.min(maxPx, Math.max(70, el.scrollHeight + 2));
  el.style.height = `${nextPx}px`;
}

function autoResizeReviseBox() {
  const el = $("revise-input");
  if (!el) return;
  el.style.height = "auto";
  const minPx = Math.max(30, Math.round(window.innerHeight * 0.03));
  const maxPx = Math.max(minPx + 20, Math.round(window.innerHeight * 0.10));
  const nextPx = Math.min(maxPx, Math.max(minPx, el.scrollHeight + 2));
  el.style.height = `${nextPx}px`;
}

function normalizeHex(val, fallback) {
  return /^#[0-9a-f]{6}$/i.test(String(val || "")) ? val : fallback;
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/* --- WIRE EVENTS --- */

function wireEvents() {
  $("tab-reel").addEventListener("click", () => setTab("reel"));
  $("tab-carousel").addEventListener("click", () => setTab("carousel"));
  $("tab-post").addEventListener("click", () => setTab("post"));
  $("tab-ai-video").addEventListener("click", () => setTab("ai-video"));
  $("tab-paper-cut").addEventListener("click", () => setTab("paper-cut"));
  $("tab-styles").addEventListener("click", () => setTab("styles"));
  $("btn-go-style-builder").addEventListener("click", () => setTab("styles"));
  document.querySelector(".tabs").addEventListener("keydown", (e) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    const tabs = [...document.querySelectorAll(".tab")];
    const i = tabs.indexOf(document.activeElement);
    if (i === -1) return;
    e.preventDefault();
    const next =
      e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : (i + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
    tabs[next].focus();
    tabs[next].click();
  });

  $("btn-new-project").addEventListener("click", async () => {
    const fmt = state.activeTab === "styles" ? "reel" : tabToFormat(state.activeTab);
    const info = FORMAT_INFO[fmt] || FORMAT_INFO.reel;
    const count = state.projects.filter((p) => (p.format || "reel") === fmt && projectMatchesPage(p)).length;
    const page = pageById(state.activePageId);
    const title = `${page ? `${page.name} ` : ""}${info.defaultPrefix} ${count + 1}`;
    const { project } = await api("/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title,
        pageId: state.activePageId || "",
        format: fmt,
        styleId:
          fmt === "ai-video"
            ? "gemini-pack-3d"
            : fmt === "paper-cut"
              ? "paper-cut-story"
              : state.styles[0]?.id || "paper-grid-action",
        characterOverlay: fmt === "ai-video" ? "both" : fmt === "paper-cut" ? "none" : "auto",
      }),
    });
    await refreshProjects(project.id);
    // Name it right away: focus the title with the default name selected.
    $("proj-title").focus();
    $("proj-title").select();
  });

  $("input-visual").addEventListener("change", (e) => uploadProjectFiles(e.target.files, "auto"));
  $("input-vo").addEventListener("change", (e) => uploadProjectFiles(e.target.files, "voiceover"));
  $("input-char-vo").addEventListener("change", (e) => uploadProjectFiles(e.target.files, "voiceover"));
  $("input-music").addEventListener("change", (e) => uploadProjectFiles(e.target.files, "music"));

  const dz = $("media-dropzone");
  dz.addEventListener("dragover", (e) => {
    e.preventDefault();
    dz.classList.add("dragover");
  });
  dz.addEventListener("dragleave", () => dz.classList.remove("dragover"));
  dz.addEventListener("drop", (e) => {
    e.preventDefault();
    dz.classList.remove("dragover");
    uploadProjectFiles(e.dataTransfer.files, "auto");
  });

  [
    "proj-title",
    "proj-character",
    "proj-audio-mode",
    "proj-voice",
    "proj-voice-lakshay",
    "proj-voice-claude",
    "proj-voice-ann",
    "proj-paper-theme",
    "proj-paper-layout",
    "pc-color-bg",
    "pc-color-card",
    "pc-color-accent",
    "pc-color-text",
    "proj-language",
    "proj-duration",
    "proj-slides",
    "proj-day",
    "proj-stat",
    "proj-idea",
    "proj-story",
    "proj-caption",
  ].forEach((id) =>
    $(id)?.addEventListener("change", async () => {
      if (id === "proj-audio-mode" || id === "proj-voice" || id === "proj-voice-lakshay" || id === "proj-voice-claude" || id === "proj-voice-ann") {
        updateVoiceControlsState();
  refreshEstimatedDuration();
      }
      if (id === "proj-story" && $("proj-audio-mode").value === "hybrid") {
        refreshHybridLines();
      }
      if (id === "proj-paper-theme") {
        const theme = $("proj-paper-theme").value;
        $("field-paper-colors").classList.toggle("hidden", theme !== "custom");
        const presets = {
          "builder-kraft": { bg: "#f3ede3", card: "#fffdf9", accent: "#f97316", text: "#111827" },
          "dark-terminal": { bg: "#0b1220", card: "#142136", accent: "#f97316", text: "#f8fafc" },
          "editorial-cream": { bg: "#fbf7ee", card: "#ffffff", accent: "#15803d", text: "#1f1914" },
          "pastel-scrapbook": { bg: "#fbe7e6", card: "#fbfaf7", accent: "#e25845", text: "#231815" },
        };
        if (presets[theme]) {
          $("pc-color-bg").value = presets[theme].bg;
          $("pc-color-card").value = presets[theme].card;
          $("pc-color-accent").value = presets[theme].accent;
          $("pc-color-text").value = presets[theme].text;
        }
      }
      await saveActiveProjectFields();
      refreshEstimatedDuration();
      if (id === "proj-title") {
        const row = document.querySelector(`#project-list .list-item[data-pid="${state.activeProjectId}"] .list-item-title`);
        if (row) row.textContent = $("proj-title").value.trim() || "Untitled";
      }
      if (id === "proj-character") await refreshProjects(state.activeProjectId);
    }),
  );

  // Caption look: the sample follows every tweak; the project saves when a control settles.
  ["cap-font", "cap-text", "cap-hl", "cap-outline"].forEach((id) => {
    $(id).addEventListener("input", () => {
      state.capCustom = true;
      updateCaptionSample();
    });
    $(id).addEventListener("change", async () => {
      state.capCustom = true;
      $("cap-reset").classList.remove("hidden");
      updateCaptionSample();
      await saveActiveProjectFields();
    });
  });
  $("cap-on").addEventListener("change", async () => {
    updateCaptionSample();
    await saveActiveProjectFields();
  });
  $("cap-reset").addEventListener("click", async () => {
    const p = state.projects.find((x) => x.id === state.activeProjectId);
    if (!p) return;
    const fmt = p.format || "reel";
    const style = fmt === "ai-video" ? state.aiVideoStyle : fmt === "paper-cut" ? state.paperCutStyle : state.styles.find((s) => s.id === p.styleId) || state.styles[0];
    renderCaptionControls({ ...p, captionLook: null }, fmt, style);
    await saveActiveProjectFields();
  });

  $("btn-preview-voice").addEventListener("click", () => {
    const v = $("proj-voice").value || "am_michael";
    playVoiceSample(v, $("btn-preview-voice"), () => ["tts", "hybrid"].includes($("proj-audio-mode").value));
  });
  $("btn-prev-lakshay")?.addEventListener("click", () => {
    const v = $("proj-voice-lakshay").value || "am_michael";
    playVoiceSample(v, $("btn-prev-lakshay"), () => $("proj-audio-mode").value === "tts");
  });
  $("btn-prev-claude")?.addEventListener("click", () => {
    const v = $("proj-voice-claude").value || "bm_george";
    playVoiceSample(v, $("btn-prev-claude"), () => ["tts", "hybrid"].includes($("proj-audio-mode").value));
  });
  $("btn-prev-ann")?.addEventListener("click", () => {
    const v = $("proj-voice-ann").value || "af_nova";
    playVoiceSample(v, $("btn-prev-ann"), () => ["tts", "hybrid"].includes($("proj-audio-mode").value));
  });
  $("btn-refresh-hybrid-lines")?.addEventListener("click", async () => {
    await saveActiveProjectFields();
    await refreshHybridLines();
  });

  $("btn-generate-script")?.addEventListener("click", async () => {
    const btn = $("btn-generate-script");
    const status = $("script-gen-status");
    const idea = $("proj-idea")?.value.trim() || $("proj-story").value.trim();
    if (!idea) {
      notify("Please type a script idea first.");
      $("proj-idea")?.focus();
      return;
    }
    if (!$("proj-idea").value.trim()) $("proj-idea").value = idea;
    const p = state.projects.find((x) => x.id === state.activeProjectId);
    const fmt = p?.format || tabToFormat(state.activeTab);
    btn.disabled = true;
    btn.textContent = "Writing script…";
    if (status) status.textContent = "Calling AI to format your idea for this format & voice setup...";
    try {
      const res = await api("/api/scripts/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          idea,
          format: fmt,
          audioMode: $("proj-audio-mode")?.value || "tts",
          castMode: $("proj-character")?.value || "both",
          language: $("proj-language")?.value || "english",
          targetDurationSec: Number($("proj-duration")?.value) || 25,
          slideCount: Number($("proj-slides")?.value) || 4,
          projectId: state.activeProjectId,
        }),
      });
      if (res.postCaptionFilled && state.captionDirty !== state.activeProjectId) $("proj-caption").value = res.postCaptionFilled;
      if (res.script) {
        $("proj-story").value = res.script;
        autoResizeStoryBox();
      }
      if (res.title && /^(my first |untitled )/i.test($("proj-title").value.trim())) {
        $("proj-title").value = res.title;
      }
      await saveActiveProjectFields();
      if ($("proj-audio-mode")?.value === "hybrid") {
        await refreshHybridLines();
      }
      refreshEstimatedDuration();
      if (status) {
        const parts = [];
        if (res.viralityInsight) parts.push(`Viral angle: ${res.viralityInsight}`);
        if (res.notes) parts.push(res.notes);
        status.textContent = `${parts.join("  •  ")} (${res.provider || "AI"})`;
      }
    } catch (err) {
      if (status) status.textContent = `Could not write the script: ${err.message}`;
      notify(`Could not write the script: ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = "✨ Write script from idea";
    }
  });

  $("btn-open-clone-1")?.addEventListener("click", openCloneVoiceModal);
  $("btn-open-clone-2")?.addEventListener("click", openCloneVoiceModal);
  $("btn-close-clone")?.addEventListener("click", () => closeModal("clone-voice-modal"));
  $("clone-voice-modal")?.querySelector(".modal-backdrop")?.addEventListener("click", () => closeModal("clone-voice-modal"));
  $("input-clone-file")?.addEventListener("change", (e) => {
    const f = e.target.files?.[0];
    if (f) setCloneSampleBlob(f, f.name, `Selected: ${f.name}`);
  });
  $("btn-clone-use-latest")?.addEventListener("click", async () => {
    const url = $("btn-clone-use-latest")?.dataset.url;
    const fname = $("btn-clone-use-latest")?.dataset.fname || "latest.wav";
    if (!url) return;
    const resp = await fetch(url);
    const blob = await resp.blob();
    setCloneSampleBlob(blob, fname, `Loaded from recording: ${fname}`);
  });
  $("btn-clone-rec")?.addEventListener("click", async () => {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      notify("Microphone recording unavailable in this browser.");
      return;
    }
    try {
      // Browser clean-up (noise suppression, echo cancel, auto volume) strips out what makes a voice recognisable.
      const audioConstraint = {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 1,
        ...(state.selectedMicId ? { deviceId: { exact: state.selectedMicId } } : {}),
      };
      const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraint });
      cloneRecState.stream = stream;
      cloneRecState.chunks = [];
      const mr = new MediaRecorder(stream);
      cloneRecState.recorder = mr;
      mr.ondataavailable = (ev) => {
        if (ev.data?.size > 0) cloneRecState.chunks.push(ev.data);
      };
      mr.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const rawBlob = new Blob(cloneRecState.chunks, { type: mr.mimeType || "audio/webm" });
        let outBlob = rawBlob;
        let ext = "webm";
        try {
          const Ctx = window.AudioContext || window.webkitAudioContext;
          if (Ctx) {
            const c = new Ctx();
            const buf = await c.decodeAudioData(await rawBlob.arrayBuffer());
            const w = audioBufferToWavBlob(buf);
            outBlob = w.blob;
            ext = "wav";
            await c.close().catch(() => {});
          }
        } catch {}
        setCloneSampleBlob(outBlob, `clone-sample.${ext}`, `Recorded sample ready (${(outBlob.size / 1024).toFixed(0)} KB)`);
        $("btn-clone-rec").disabled = false;
        $("btn-clone-stop").disabled = true;
      };
      mr.start(250);
      $("btn-clone-rec").disabled = true;
      $("btn-clone-stop").disabled = false;
      $("clone-sample-status").textContent = "Recording... speak energetically for 8–12 seconds";
    } catch (err) {
      notify(`Mic failed: ${err.message}`);
    }
  });
  $("btn-clone-stop")?.addEventListener("click", () => {
    try { cloneRecState.recorder?.stop(); } catch {}
  });
  $("btn-create-clone")?.addEventListener("click", async () => {
    if (!cloneRecState.blob) return;
    const name = $("clone-name")?.value.trim() || "My Cloned Voice";
    const btn = $("btn-create-clone");
    btn.disabled = true;
    btn.textContent = "Cloning voice...";
    try {
      const { jobId } = await api(
        `/api/voices/clone?name=${encodeURIComponent(name)}&filename=${encodeURIComponent(cloneRecState.filename)}`,
        { method: "POST", body: cloneRecState.blob },
      );
      pollJob(jobId, {
        panelId: "clone-job-panel",
        stageId: "clone-job-stage",
        pctId: "clone-job-pct",
        fillId: "clone-job-fill",
        logId: "clone-job-log",
        onDone: async (result) => {
          await refreshVoices();
          const newId = result?.clone?.id;
          if (newId) {
            if ($("proj-voice")) $("proj-voice").value = newId;
            if ($("proj-voice-lakshay") && !$("proj-voice-lakshay").disabled) {
              $("proj-voice-lakshay").value = newId;
            }
            await saveActiveProjectFields();
          }
          btn.disabled = false;
          btn.textContent = "🧬 Create cloned voice";
        },
        onError: () => {
          btn.disabled = false;
          btn.textContent = "🧬 Create cloned voice";
        },
      });
    } catch (err) {
      notify(`Voice cloning failed: ${err.message}`);
      btn.disabled = false;
      btn.textContent = "🧬 Create cloned voice";
    }
  });

  $("btn-open-recorder-1")?.addEventListener("click", openVoiceRecorderSection);
  $("btn-open-recorder-2")?.addEventListener("click", openVoiceRecorderSection);
  $("input-rec-upload")?.addEventListener("change", (e) => uploadProjectFiles(e.target.files, "voiceover", { replace: true }));
  $("btn-rec-start")?.addEventListener("click", () => startVoiceRecording(null));
  $("btn-rec-pause")?.addEventListener("click", togglePauseVoiceRecording);
  $("btn-rec-stop")?.addEventListener("click", stopVoiceRecording);
  $("btn-rec-clear")?.addEventListener("click", () => {
    if (rec.blob) {
      clearLocalRecording();
    } else {
      startVoiceRecording();
    }
  });
  $("btn-rec-use")?.addEventListener("click", useRecordingInVideo);
  $("btn-rec-play")?.addEventListener("click", () => togglePlayAudioEl($("rec-audio-player"), $("btn-rec-play")));
  $("rec-pol-speed")?.addEventListener("input", () => {
    if ($("rec-pol-speed-val")) $("rec-pol-speed-val").textContent = `${Number($("rec-pol-speed").value).toFixed(2)}x`;
  });
  $("btn-rec-pol-apply")?.addEventListener("click", async () => {
    const proj = state.projects.find((x) => x.id === state.activeProjectId);
    const savedVo = (proj?.media || []).find((m) => m.role === "voiceover");
    if (!savedVo) return;
    const btn = $("btn-rec-pol-apply");
    btn.disabled = true;
    btn.textContent = "Polishing...";
    try {
      await applyAudioPolish(
        savedVo.id,
        {
          studioPunch: Boolean($("rec-pol-punch")?.checked),
          speed: Number($("rec-pol-speed")?.value || 1.0),
          trimStartSec: Number($("rec-pol-ss")?.value || 0),
          trimEndSec: Number($("rec-pol-se")?.value || 0),
        },
        "#rec-audio-player",
      );
    } finally {
      btn.disabled = false;
      btn.textContent = "✓ Apply & Play";
    }
  });
  $("btn-rec-pol-reset")?.addEventListener("click", async () => {
    const proj = state.projects.find((x) => x.id === state.activeProjectId);
    const savedVo = (proj?.media || []).find((m) => m.role === "voiceover");
    if (!savedVo) return;
    await applyAudioPolish(savedVo.id, { resetOriginal: true }, "#rec-audio-player");
  });
  ["rec-mic-select", "hyb-mic-select"].forEach((id) => {
    $(id)?.addEventListener("change", (e) => {
      state.selectedMicId = e.target.value || "";
      if ($("rec-mic-select")) $("rec-mic-select").value = state.selectedMicId;
      if ($("hyb-mic-select")) $("hyb-mic-select").value = state.selectedMicId;
    });
  });
  ["play", "pause", "ended"].forEach((ev) => {
    $("rec-audio-player")?.addEventListener(ev, () => {
      const aud = $("rec-audio-player");
      if ($("btn-rec-play")) $("btn-rec-play").textContent = aud.paused ? "▶ Play" : "❚❚ Pause";
    });
  });
  $("proj-story").addEventListener("input", autoResizeStoryBox);
  $("revise-input").addEventListener("input", autoResizeReviseBox);
  window.addEventListener("resize", () => {
    autoResizeStoryBox();
    autoResizeReviseBox();
  });

  $("btn-toggle-frames").addEventListener("click", () => {
    state.framesOpenFor = state.framesOpenFor === state.activeProjectId ? null : state.activeProjectId;
    renderActiveProject();
  });
  $("btn-generate-draft").addEventListener("click", () => runProjectAction("preview-frames"));
  $("btn-discard").addEventListener("click", (e) => {
    if (!confirmClick(e.currentTarget, "Discard? Click again")) return;
    discardActiveVersion();
  });
  $("btn-discard-rebuild").addEventListener("click", (e) => {
    if (!confirmClick(e.currentTarget, "Discard and rebuild?")) return;
    discardActiveVersion({ rebuild: true });
  });
  $("btn-confirm-render").addEventListener("click", () => runProjectAction("render", { quality: "draft" }));
  $("btn-revise").addEventListener("click", () => {
    const feedback = $("revise-input").value.trim();
    if (!feedback) return;
    runProjectAction("revise", { feedback });
  });
  $("btn-revise-draft")?.addEventListener("click", () => {
    const feedback = $("revise-input").value.trim();
    runProjectAction("revise-draft", { feedback });
  });
  $("btn-export-final").addEventListener("click", () => runProjectAction("export", { quality: "high" }));

  // Style builder
  $("input-ref-reels").addEventListener("change", (e) => uploadStyleFiles(e.target.files, "ref"));
  $("input-ref-materials").addEventListener("change", (e) => uploadStyleFiles(e.target.files, "material"));

  $("btn-analyze-style").addEventListener("click", async () => {
    if (!state.styleDraftId) {
      notify("Please upload at least one raw reference reel or material first.");
      return;
    }
    const name = $("style-name-input").value.trim() || "My Custom Style";
    const notes = $("style-notes-input").value.trim();
    $("btn-analyze-style").disabled = true;
    try {
      const { jobId } = await api(`/api/styles/draft/${state.styleDraftId}/analyze`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, notes }),
      });
      pollJob(jobId, {
        panelId: "style-job-panel",
        stageId: "style-job-stage",
        pctId: "style-job-pct",
        fillId: "style-job-fill",
        logId: "style-job-log",
        onDone: (res) => {
          $("style-analyze-status").textContent = `Analyzed via ${res.provider}`;
          showBlueprint(res.style);
        },
      });
    } finally {
      $("btn-analyze-style").disabled = false;
    }
  });

  ["bp-accent", "bp-card-bg", "bp-card-text", "bp-card-border", "bp-caption-style", "bp-card-variant", "bp-min-shot", "bp-max-shot"].forEach((id) =>
    $(id).addEventListener("input", updateMockStylePreview),
  );

  $("btn-mock-photo").addEventListener("click", () => {
    $("mock-bg-img").classList.remove("hidden");
    $("mock-bg-video").classList.add("hidden");
    $("style-live-preview").classList.remove("is-animated");
    $("btn-mock-photo").classList.replace("btn-ghost", "btn-accent");
    $("btn-mock-clip").classList.replace("btn-accent", "btn-ghost");
    $("mock-bg-video").pause();
    $("btn-mock-photo").setAttribute("aria-pressed", "true");
    $("btn-mock-clip").setAttribute("aria-pressed", "false");
  });
  $("btn-mock-clip").addEventListener("click", () => {
    $("mock-bg-img").classList.add("hidden");
    $("mock-bg-video").classList.remove("hidden");
    $("mock-bg-video").play().catch(() => {});
    $("style-live-preview").classList.add("is-animated");
    $("btn-mock-clip").classList.replace("btn-ghost", "btn-accent");
    $("btn-mock-photo").classList.replace("btn-accent", "btn-ghost");
    $("btn-mock-clip").setAttribute("aria-pressed", "true");
    $("btn-mock-photo").setAttribute("aria-pressed", "false");
  });

  $("btn-save-style").addEventListener("click", async () => {
    if (!state.blueprint) return;
    const isSavedEdit = Boolean(state.blueprint.isInspectingSaved);
    const keepSameCustomId = isSavedEdit && !state.blueprint.builtin;
    const newName = $("style-name-input").value.trim() || (isSavedEdit && state.blueprint.builtin ? `${state.blueprint.name} Copy` : state.blueprint.name);
    const style = {
      ...state.blueprint,
      id: keepSameCustomId ? state.blueprint.id : undefined,
      builtin: false,
      overwrite: keepSameCustomId,
      name: newName,
      description: $("bp-desc").value.trim(),
      palette: {
        ...state.blueprint.palette,
        accent: $("bp-accent").value,
        cardBg: $("bp-card-bg").value,
        cardText: $("bp-card-text").value,
        cardBorder: $("bp-card-border").value,
      },
      typography: {
        ...state.blueprint.typography,
        captionStyle: $("bp-caption-style").value,
      },
      cards: {
        ...state.blueprint.cards,
        variant: $("bp-card-variant").value,
      },
      pacing: {
        ...state.blueprint.pacing,
        minShotSec: Number($("bp-min-shot").value) || 1.2,
        maxShotSec: Number($("bp-max-shot").value) || 3.0,
      },
    };
    const { style: saved } = await api("/api/styles", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ draftId: state.styleDraftId, style }),
    });
    state.styleDraftId = null;
    state.selectedStyleId = saved.id;
    $("ref-reels-list").innerHTML = "";
    $("ref-materials-list").innerHTML = "";
    await refreshStyles();
    if (state.activeProjectId) {
      await api(`/api/projects/${state.activeProjectId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ styleId: saved.id }),
      });
      await refreshProjects(state.activeProjectId);
    }
    await setTab(state.lastCreateTab || "reel");
  });

  // Settings modal
  $("btn-settings").addEventListener("click", async () => {
    $("settings-feedback").textContent = "";
    $("pron-feedback").textContent = "";
    openModal("settings-modal");
    try {
      const { text } = await api("/api/pronunciations");
      $("cfg-pronunciations").value = text || "";
    } catch {
      $("pron-feedback").className = "feedback-msg is-err";
      $("pron-feedback").textContent = "Restart Reel Studio (start.bat) to use the pronunciation list.";
    }
  });
  $("btn-save-pron").addEventListener("click", async () => {
    const btn = $("btn-save-pron");
    btn.disabled = true;
    try {
      const res = await api("/api/pronunciations", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: $("cfg-pronunciations").value }),
      });
      $("cfg-pronunciations").value = res.text || "";
      $("pron-feedback").className = "feedback-msg is-ok";
      $("pron-feedback").textContent =
        `Saved ${res.count} word${res.count === 1 ? "" : "s"}.` +
        (res.projectsToRevoice ? ` ${res.projectsToRevoice} draft${res.projectsToRevoice === 1 ? "" : "s"} will get a fresh voice on the next render.` : "");
    } catch (err) {
      $("pron-feedback").className = "feedback-msg is-err";
      $("pron-feedback").textContent = `Could not save: ${err.message}`;
    } finally {
      btn.disabled = false;
    }
  });
  $("btn-close-settings").addEventListener("click", () => closeModal("settings-modal"));
  $("settings-modal").querySelector(".modal-backdrop").addEventListener("click", () => closeModal("settings-modal"));

  $("btn-test-key").addEventListener("click", async () => {
    $("settings-feedback").className = "feedback-msg";
    $("settings-feedback").textContent = "Testing Gemini key…";
    try {
      const res = await api("/api/config/test-gemini", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          geminiApiKey: $("cfg-api-key").value,
          geminiModel: $("cfg-gemini-model").value,
        }),
      });
      $("settings-feedback").className = "feedback-msg is-ok";
      $("settings-feedback").textContent = `Key works. Model picked: ${res.pickedModel}`;
    } catch (err) {
      $("settings-feedback").className = "feedback-msg is-err";
      $("settings-feedback").textContent = `Key test failed: ${err.message}`;
    }
  });

  $("btn-save-settings").addEventListener("click", async () => {
    const btn = $("btn-save-settings");
    btn.disabled = true;
    try {
      await api("/api/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: $("cfg-mode").value,
          // Empty box = keep the saved key (never overwrite it with a blank or a placeholder).
          geminiApiKey: $("cfg-api-key").value.trim() || "__KEEP__",
          geminiModel: $("cfg-gemini-model").value,
          ollamaModel: $("cfg-ollama-model").value,
        }),
      });
      await refreshHealthAndConfig();
      closeModal("settings-modal");
      notify("Settings saved.", "ok");
    } catch (err) {
      $("settings-feedback").className = "feedback-msg is-err";
      $("settings-feedback").textContent = `Could not save: ${err.message}`;
    } finally {
      btn.disabled = false;
    }
  });
}

// ---------- Instagram pages ----------
async function refreshPages() {
  try {
    const { pages } = await api("/api/pages");
    state.pages = pages || [];
    state.pagesAvailable = true;
  } catch (err) {
    // An older server without pages: keep the app working, hide the switcher.
    state.pages = [];
    state.pagesAvailable = false;
    if (!/not found|404/i.test(err.message)) notify(`Could not load pages: ${err.message}`);
  }
  if (state.activePageId && !pageById(state.activePageId)) setActivePage("");
  renderPageOptions();
}

function setActivePage(id) {
  state.activePageId = id || "";
  if (state.activePageId) localStorage.setItem("rs.activePage", state.activePageId);
  else localStorage.removeItem("rs.activePage");
}

function renderPageOptions() {
  const opts = state.pages.map((pg) => `<option value="${escapeHtml(pg.id)}">${escapeHtml(pg.name)}</option>`).join("");
  $("page-select").innerHTML = `<option value="">All pages</option>${opts}`;
  $("page-select").value = state.activePageId;
  $("proj-page").innerHTML = `<option value="">No page</option>${opts}`;
  const current = state.projects.find((x) => x.id === state.activeProjectId);
  $("proj-page").value = pageById(current?.pageId) ? current.pageId : "";
  document.querySelector(".page-switch").classList.toggle("hidden", !state.pagesAvailable);
  $("proj-page").closest(".field").classList.toggle("hidden", !state.pagesAvailable || !state.pages.length);
  $("page-style").innerHTML = `<option value="">No default</option>${state.styles
    .filter((s) => s.id !== "gemini-pack-3d" && s.id !== "paper-cut-story")
    .map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)}</option>`)
    .join("")}`;
}

let editingPageId = null;
function renderPagesList() {
  const list = $("pages-list");
  if (!state.pages.length) {
    list.innerHTML = `<p class="muted">No pages yet. Add one for each Instagram account you post to.</p>`;
  } else {
    list.innerHTML = state.pages
      .map((pg) => {
        const count = state.projects.filter((p) => p.pageId === pg.id).length;
        return `<div class="list-item ${pg.id === editingPageId ? "active" : ""}" data-page-id="${escapeHtml(pg.id)}">
          <span class="page-swatch" style="background:${escapeHtml(pg.accent || "transparent")}" aria-hidden="true"></span>
          <div style="min-width:0">
            <div class="list-item-title">${escapeHtml(pg.name)}</div>
            <div class="list-item-sub">${pg.handle ? `@${escapeHtml(pg.handle)} · ` : ""}${count} project${count === 1 ? "" : "s"}</div>
          </div>
        </div>`;
      })
      .join("");
  }
  list.querySelectorAll(".list-item").forEach((el) => {
    makeKeyboardClickable(el);
    el.addEventListener("click", () => editPage(el.dataset.pageId));
  });
}

function editPage(id) {
  const pg = pageById(id);
  editingPageId = pg?.id || null;
  $("page-form-title").textContent = pg ? `Edit ${pg.name}` : "New page";
  $("page-name").value = pg?.name || "";
  $("page-handle").value = pg?.handle ? `@${pg.handle}` : "";
  $("page-accent").value = (pg?.accent || "#8C84FF").toLowerCase();
  $("page-accent-on").checked = Boolean(pg?.accent);
  $("page-language").value = pg?.language || "english";
  $("page-style").value = pg?.defaultStyleId || "";
  $("page-footer").value = pg?.captionFooter || "";
  $("page-form-error").classList.add("hidden");
  $("btn-page-delete").classList.toggle("hidden", !pg);
  renderPagesList();
}

function openPagesModal() {
  renderPageOptions();
  openModal("pages-modal");
  editPage(state.activePageId || state.pages[0]?.id || null);
  $("page-name").focus();
}

function wirePageEvents() {
  $("btn-change-style").addEventListener("click", () => {
    state.stylePickerOpenFor = state.stylePickerOpenFor === state.activeProjectId ? null : state.activeProjectId;
    renderStylePicker();
    if (state.stylePickerOpenFor) $("style-picker").querySelector(".style-card.selected")?.focus();
  });
  $("page-select").addEventListener("change", async () => {
    setActivePage($("page-select").value);
    if (state.activeTab === "styles") return;
    await ensureProjectForFormat(tabToFormat(state.activeTab));
  });
  $("btn-manage-pages").addEventListener("click", openPagesModal);
  $("btn-close-pages").addEventListener("click", () => closeModal("pages-modal"));
  $("pages-modal").querySelector(".modal-backdrop").addEventListener("click", () => closeModal("pages-modal"));
  $("btn-page-new").addEventListener("click", () => {
    editPage(null);
    $("page-name").focus();
  });
  $("page-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("btn-page-save");
    const body = {
      name: $("page-name").value.trim(),
      handle: $("page-handle").value.trim(),
      accent: $("page-accent-on").checked ? $("page-accent").value : "",
      language: $("page-language").value,
      defaultStyleId: $("page-style").value,
      captionFooter: $("page-footer").value.trim(),
    };
    btn.disabled = true;
    try {
      const { page } = await api(editingPageId ? `/api/pages/${editingPageId}` : "/api/pages", {
        method: editingPageId ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const isNew = !editingPageId;
      await refreshPages();
      editPage(page.id);
      if (isNew && !state.activePageId) {
        setActivePage(page.id);
        renderPageOptions();
        if (state.activeTab !== "styles") await ensureProjectForFormat(tabToFormat(state.activeTab));
      } else {
        renderProjectList();
      }
      notify(isNew ? `Page "${page.name}" added.` : "Page saved.", "ok");
    } catch (err) {
      $("page-form-error").textContent = err.message;
      $("page-form-error").classList.remove("hidden");
    } finally {
      btn.disabled = false;
    }
  });
  $("page-accent").addEventListener("input", () => {
    $("page-accent-on").checked = true;
  });
  $("btn-page-delete").addEventListener("click", async (e) => {
    if (!editingPageId) return;
    if (!confirmClick(e.currentTarget, "Delete page? Projects stay")) return;
    const id = editingPageId;
    try {
      const { unassigned } = await api(`/api/pages/${id}`, { method: "DELETE" });
      if (state.activePageId === id) setActivePage("");
      await refreshPages();
      await refreshProjects(state.activeProjectId);
      editPage(state.pages[0]?.id || null);
      notify(unassigned ? `Page deleted. ${unassigned} project${unassigned === 1 ? "" : "s"} kept under "No page".` : "Page deleted.", "ok");
    } catch (err) {
      notify(err.message);
    }
  });
  $("proj-page").addEventListener("change", async () => {
    await saveActiveProjectFields();
    const moved = !projectMatchesPage(state.projects.find((x) => x.id === state.activeProjectId) || {});
    if (moved) {
      notify(`Moved to ${pageById($("proj-page").value)?.name || "No page"}.`, "ok");
      await ensureProjectForFormat(tabToFormat(state.activeTab));
    } else {
      renderProjectList();
    }
  });
  $("btn-empty-new").addEventListener("click", () => $("btn-new-project").click());
  $("proj-caption").addEventListener("input", () => {
    state.captionDirty = state.activeProjectId;
  });
  $("btn-copy-caption").addEventListener("click", async () => {
    const text = $("proj-caption").value.trim();
    if (!text) return notify("Write a caption first.", "info");
    try {
      await navigator.clipboard.writeText(text);
      notify("Caption copied.", "ok");
    } catch {
      $("proj-caption").select();
      notify("Press Ctrl+C to copy the selected caption.", "info");
    }
  });
}

(async function init() {
  wireEvents();
  wirePageEvents();
  // The health check can take seconds (it probes the offline AI); don't block projects on it.
  refreshHealthAndConfig().catch((err) => {
    $("engine-status-text").textContent = "Engine check failed";
    $("btn-settings").classList.add("is-err");
    notify(`Could not check the AI engine: ${err.message}`);
  });
  await refreshVoices();
  await refreshMicDevices();
  await refreshStyles();
  await refreshPages();
  await refreshProjects();
})();
