# Reel Studio

Local web app (one user) that makes Instagram reels, AI videos, paper-cut reels, carousels and posts for several Instagram pages. Export only: the owner posts to Instagram by hand. Product facts: PRODUCT.md. Design system: DESIGN.md.

## Run and test
- Start: `start.bat` (kills whatever is on port 4173, then runs `node server.mjs`). Node 22+.
- Tests: `npm test` (node:test, `test/*.test.mjs`). Run after every change.
- To try changes against real-looking data, copy `storage/` to the scratchpad and run a second server with `REEL_STUDIO_STORAGE=<copy> PORT=4199 node server.mjs`. Never test against the real `storage/`.

## Stack
- Plain `http` server (`server.mjs`), vanilla JS frontend (`public/app.js`, `index.html`, `styles.css`); no build step.
- Rendering: HyperFrames + FFmpeg. AI: Gemini, then Ollama or the built-in planner as fallback.
- Voices: Kokoro TTS; voice cloning with Chatterbox Turbo in `.voice-clone-venv` (`python/voice_clone.py`). A cloned voice must never silently fall back to another voice.
- Jobs run one at a time from an in-memory queue (`lib/jobs.mjs`).

## Don't
- Don't stop the owner's server on port 4173; they may be editing a draft on it.
- Don't read, print or commit the Gemini key (`storage/config.json`, gitignored) or any `.env`.
- Don't bring back the violet "Hybrid Coach" look; keep the darkroom design in DESIGN.md.
- Don't tint the video preview, phone frame or style-preview mock with UI colours.
- Don't delete projects, voice clones or styles without asking.
