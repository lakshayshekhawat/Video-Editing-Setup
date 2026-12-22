# Reel Studio design: "contact sheet / darkroom"

Chosen by the owner on 2026-12-22, over a riso-print look and a plain standard look. It replaces the violet "Hybrid Coach" look, which the owner rejected. Product facts live in PRODUCT.md.

## Idea

A photographer's bench: cream proof-paper panels on a graphite ground. Red grease pencil marks the one thing to do next. The video and frames are the photographs; the app's chrome never tints them.

## Tokens (public/styles.css `:root`)

| Token | Value | Use |
|---|---|---|
| field (`--field-1/2`, `--topbar-bg`) | #2A2826 | page ground and header |
| `--panel` / `--panel-2` / `--panel-3` | #F6F1E7 / #EBE4D6 / #DDD4C2 | panels, wells, pressed |
| `--bg` | #FFFDF8 | inputs, line cards |
| `--border` / `--border-strong` | #D6CCB9 / #8A7F6C | hairlines / hover, dashed drop zone |
| `--text` / `--muted` / `--faint` | #23201B / #625A4C / #6B6355 | ink |
| `--accent` (grease pencil) | #B22B19, ink #FFFFFF | the single next-step action, selection, recording |
| ok / warn / err / info | #2F6B2D / #855600 / #B42318 / #3B5B7A | states, each with a 8–10% tint |
| `--radius` | 4px (pills stay round) | |

Header controls on the graphite: #34312E fill, #4A4641 border, #F3EDE2 text; hover #3B3834.

## Type

- Headings: Newsreader (self-hosted in public/fonts, variable, roman and italic). Section headings and the wordmark are italic, weight 600.
- Body and controls: Manrope (self-hosted, variable).

## Signature

The primary button is circled in grease pencil: a 2px accent outline offset 4px around a pill. Each step has exactly one (frames → draft → final → download); app.js `emphasize()` moves it. Selected project and selected style take a red hairline. Nothing else is red except recording and errors.

## Rules

- No panel shadows (they read as nested cards); panels separate from the graphite by value alone. Dialogs and toasts keep a soft shadow.
- The phone frame, frames grid and style-preview mock keep their own dark or video colours.
- Record buttons are neutral with a red dot; they go solid red only while recording.
- Contrast at least 4.5:1 for text (checked with the impeccable detector, 2026-12-22).
