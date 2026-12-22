# Reel Studio — Local AI Reel Maker

Reel Studio is a self-contained local web app inside `Video Editing AntiGravity/reel-studio/` that turns your video clips and pictures into styled `1080×1920` vertical reels, and lets you build new reusable styles by feeding it raw reference reels and brand materials.

---

## 1. What Was Built

- **Local Web Server & Organized Storage:** Runs locally on `http://127.0.0.1:4173`. Every reel project, uploaded clip/picture, preview frame, render, cover image, and custom style lives neatly inside `storage/`, so you never move files between folders manually.
- **Two-Tab Studio Interface:**
  - **Create Reel:** Upload clips, photos, optional voiceover, and optional music → pick a style → choose audio/narration mode → inspect **4 key frames first** → confirm and render draft or final HD video.
  - **Style Builder:** Click any saved style to inspect its **Live Style Preview** over sample footage/photos, or upload 1–3 raw reference reels + brand materials to extract and save a brand-new style.
- **4-Frame Confirmation Gate:** Clicking **Preview 4 Main Frames** builds the storyboard and captures 4 PNG still frames (`Hook`, `Story / Chapter`, `Action / Highlight`, `Closing`) in seconds. Full video rendering only runs after you confirm those frames (saving time and RAM).
- **Dual AI Engine (Gemini Free API + 100% Offline Fallback):**
  - **With a Gemini API Key:** Uses Google Gemini’s multimodal Flash models to watch your clips, photos, and reference reels, plan cuts/hooks/captions, and extract visual styles.
  - **Offline / Fallback Mode:** Automatically uses local `faster-whisper` (speech-to-text), `PySceneDetect` + `OpenCV` (cuts, pacing, color palettes, beat detection), `Ollama` (`llama3.2:3b`), and `HyperFrames` + `FFmpeg` with zero API key needed.
- **Low-Memory Safe Rendering:** Uses HyperFrames `--low-memory-mode --workers 1` and a single sequential job queue so your 7.4 GB RAM PC renders reliably without crashing.

---

## 2. How to Use It

### Start the App
1. Open `Video Editing AntiGravity/reel-studio/` and double-click **`start.bat`** (or run `node server.mjs` in a terminal).
2. Open **`http://127.0.0.1:4173`** in your browser.

### Connect Gemini (Optional)
1. Click the status pill in the top-right corner (**Settings**).
2. Paste one **Google Gemini API Key** from Google AI Studio and click **Test Gemini Key**, then **Save Settings**.
3. Leave it blank (or choose **100% Offline Local Only**) anytime to run purely on your PC. *(Note: consumer Gemini AI Pro subscriptions do not carry over to API keys; API keys use Google AI Studio's Free Tier.)*

### Tab 1 — Create a Reel
1. Click **+ New** under **Your Reels** (or pick an existing reel).
2. Drag & drop your **video clips and pictures** (plus optional **Voiceover** or **Music**).
3. Click a style under **Choose Style**.
4. Choose **Audio & Narration** (`Auto`, `Talking audio in clips`, `My uploaded voiceover`, `Music + text cards`, or `Auto AI voiceover`), **Language** (`English` or `Hinglish`), **Target Length**, and any optional story notes, Day #, or Key Stat.
5. Click **Preview 4 Main Frames** and review the 4 key frames on the right.
   - Need tweaks? Type plain-English notes (e.g., *"make cuts faster, change hook to..."*) and click **Update Frames**.
   - Happy with the frames? Click **Confirm Frames & Render Draft**, watch the video preview, then click **Render Final HD + Cover** and download your MP4 + cover PNG.

### Tab 2 — View or Create Styles
- **Inspect any saved style:** Click any style in the left **Saved Styles** list to load its palette, typography, card look, cut pacing, and rules into the **Live Style Preview** on the right (toggle between your sample photo and sample video clip).
- **Create a new style:** Enter a **Style Name** and notes, add **1–3 raw reference reels** plus optional **brand materials** (logo, images, music), click **Analyze Reels & Build Style**, adjust any colors/settings in the blueprint, and click **Save Style to Library**.

---

## 3. Folder Structure

```text
reel-studio/
├── start.bat                  # One-click Windows launcher (opens browser + starts server)
├── server.mjs                 # Local HTTP API, Range video streaming, streaming uploads
├── package.json               # Node entrypoint metadata
├── README.md                  # This guide
├── lib/
│   ├── paths.mjs              # Folder paths, config load/save, path safety helpers
│   ├── jobs.mjs               # Single-concurrency background job queue & progress logs
│   ├── media.mjs              # FFmpeg/FFprobe, clip/photo prep, Whisper, beat detection, TTS
│   ├── gemini.mjs             # Google Gemini API client (File API upload + JSON planning)
│   ├── local-ai.mjs           # Offline Ollama + OpenCV/SceneDetect fallback planners
│   ├── styles.mjs             # Built-in styles, custom style CRUD, reference reel analyzer
│   ├── projects.mjs           # Reel project CRUD and media registration
│   └── composer.mjs           # HyperFrames composition builder, 4-frame snapshot, MP4 render
├── python/
│   └── media_helper.py        # Python helpers: faster-whisper, SceneDetect, OpenCV, beats
├── public/
│   ├── index.html             # Two-tab studio UI + Settings modal
│   ├── styles.css             # Studio dark theme & live preview styling
│   ├── app.js                 # Frontend state, uploads, job polling, live preview
│   └── sample/                # Sample photo & clip used for Live Style Preview
└── storage/                   # Created & managed automatically by the app
    ├── config.json            # Saved API key & engine preferences
    ├── styles/<style-id>/     # style.json, tokens.css, uploaded refs/ & materials
    └── projects/<reel-id>/    # media/, thumbs/, build/, renders/ (frames, draft, final, cover)
```

### Shared Assets Reused (Not Duplicated)
- **Renderer & GSAP:** Reuses `Video Editing AntiGravity/herk-edit-kit/node_modules/` (`hyperframes` & `gsap`).
- **Fonts & SFX:** Reuses `Video Editing AntiGravity/fatfrytries/brand/fonts/` (`Montserrat`) and `fatfrytries/sfx/` (6 sound effects).
- **Your existing `remotion/` folder:** Completely untouched and independent.
