# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

One creator (the owner) who runs several Instagram pages. Works on a laptop at a desk (about 1280–1440px wide), making reels, carousels and single-image posts, often in Hinglish or English, and often narrating with an AI clone of their own voice.

## Product Purpose

Reel Studio is a local web app (127.0.0.1:4173) that turns clips, photos, an animated character pack and a rough idea into finished Instagram files: a script, voice, frame preview, draft video, final HD video plus cover, or carousel/post slides. Success is getting from idea to a post-ready file quickly, with one clear next step at every stage.

## Positioning

Runs entirely on the owner's PC with free or local engines (Gemini free tier with offline fallback, local TTS, local voice cloning, HyperFrames rendering), uses the owner's own character pack and cloned voice, and serves all of their pages from one app.

## Operating Context

- Formats: Reel, AI Video (low-poly 3D cast), Paper-Cut (scrapbook dialogue with per-line voices), Carousel, Post; plus a Styles builder that learns a style from reference reels.
- Flow per project: setup (format, page, style, voice, options) → script (idea → script → voice lines) → frame preview → draft video → final HD + cover → download and post caption.
- Renders are slow (one to several minutes, CPU) and run one at a time in a queue.
- Export only: the owner posts and schedules on Instagram themselves. No Meta/Instagram integration.

## Capabilities and Constraints

- Instagram pages (brand kits): name, handle, accent colour, default style, language, caption footer. A page's accent recolours its renders.
- Discard a generated version and rebuild; two-step confirm for deletes.
- Cloned voice (Chatterbox Turbo) is the default narrator for new projects.
- The style preview mock and any video/frame output show the video's own look and must not take on app UI colours.
- Vanilla HTML/CSS/JS, no build step; every existing element ID and behaviour must keep working.
- All four stages feel slow or confusing to the owner today: project setup, script writing, waiting for and checking renders, and finding/exporting files.

## Brand Commitments

- Name: Reel Studio. No logo beyond a simple mark.
- Fonts are not fixed (owner allowed a change, 2026-12-22). The previous violet "Hybrid Coach" colour scheme was rejected by the owner and must not return.

## Evidence on Hand

- Character pack images (Lakshay, Claude low-poly 3D) and built-in styles under storage/styles.
- One active Paper-Cut draft ("Making Silent AI Agents Talk"). No testimonials or metrics; none to be invented.

## Product Principles

1. Always show the one next step; never make the owner hunt for it.
2. The video is the hero: preview, frames and output stay visible and uncoloured by the app's chrome.
3. Nothing is lost silently: typing, drafts, voice takes and files survive refreshes and failures, and errors say what to do.
4. Local and honest: say what engine or voice is actually being used.

## Accessibility & Inclusion

Keyboard operable, visible focus, reduced-motion support, text contrast at WCAG AA.
