// On-video caption look, set per project: on/off, font and colours.
// captionLook = null means "use the style's own look" (how captions looked before this setting existed).
// Keep CAPTION_FONTS in step with the font list in public/app.js.

// Montserrat ships with every build; the rest are Windows fonts, declared with local() because the
// renderer rejects a font family that has no @font-face.
export const CAPTION_FONTS = {
  montserrat: null,
  impact: ["Impact"],
  "arial-black": ["Arial Black", "ArialBlack"],
  bahnschrift: ["Bahnschrift Bold", "Bahnschrift"],
  "segoe-black": ["Segoe UI Black", "SegoeUIBlack"],
  trebuchet: ["Trebuchet MS Bold", "TrebuchetMS-Bold", "Trebuchet MS"],
  georgia: ["Georgia Bold", "Georgia-Bold", "Georgia"],
  comic: ["Comic Sans MS Bold", "ComicSansMS-Bold", "Comic Sans MS"],
};

function fontCss(key) {
  if (!(key in CAPTION_FONTS)) return { face: "", rule: "" }; // "style": keep the style's font
  const locals = CAPTION_FONTS[key];
  if (!locals) return { face: "", rule: ' font-family: "Montserrat", sans-serif;' };
  const src = locals.map((n) => `local("${n}")`).join(", ");
  return {
    face: `\n      @font-face { font-family: "Caption Font"; src: ${src}; font-weight: 100 900; font-style: normal; font-display: block; }`,
    rule: ' font-family: "Caption Font", sans-serif;',
  };
}

const HEX = /^#[0-9a-f]{6}$/i;

/** Cleans what the browser sent. Returns null for "style default". */
export function normalizeCaptionLook(raw) {
  if (!raw || typeof raw !== "object") return null;
  const pick = (v, fallback) => (typeof v === "string" && HEX.test(v) ? v.toLowerCase() : fallback);
  return {
    font: typeof raw.font === "string" && Object.hasOwn(CAPTION_FONTS, raw.font) ? raw.font : "style", // "style": keep the style's font
    text: pick(raw.text, "#ffffff"),
    highlight: pick(raw.highlight, "#ffd400"),
    outline: pick(raw.outline, "#000000"),
  };
}

export function captionsEnabled(proj) {
  return proj?.captionsOff !== true;
}

function outlineShadow(color, px) {
  const n = -px;
  return `${n}px ${n}px 0 ${color}, ${px}px ${n}px 0 ${color}, ${n}px ${px}px 0 ${color}, ${px}px ${px}px 0 ${color}, 0 ${n}px 0 ${color}, 0 ${px}px 0 ${color}, ${n}px 0 0 ${color}, ${px}px 0 0 ${color}, 0 ${px * 2}px ${px * 4}px rgba(0, 0, 0, 0.7)`;
}

/**
 * Extra CSS that restyles a format's caption text. Empty when the project keeps the style's look.
 * kind: "reel" | "ai-video" | "paper-cut"
 */
export function captionLookCss(proj, kind) {
  const look = normalizeCaptionLook(proj?.captionLook);
  if (!look) return "";
  const { face, rule: fontRule } = fontCss(look.font);
  if (kind === "reel") {
    return `${face}
      #captions-cues { --style-outline: ${look.outline}; }
      #captions-cues .cap-line {${fontRule} color: ${look.text}; }
      #captions-cues .cap-line.style-outline { text-shadow: ${outlineShadow(look.outline, 3)}; }
      #captions-cues .cap-word.is-hl,
      #captions-cues .cap-line.style-tape-top .cap-word.is-hl { color: ${look.highlight}; }`;
  }
  if (kind === "ai-video") {
    return `${face}
      .ai-cap-wrap, .ai-cap-wrap.is-claude {${fontRule} color: ${look.text}; text-shadow: ${outlineShadow(look.outline, 4)}; }
      .ai-cap-wrap.is-sys {${fontRule} text-shadow: ${outlineShadow(look.outline, 4)}; }`;
  }
  if (kind === "paper-cut") {
    return `${face}
      .pc-cap-pill {${fontRule} color: ${look.text}; text-shadow: ${outlineShadow(look.outline, 4)}; }`;
  }
  return "";
}
