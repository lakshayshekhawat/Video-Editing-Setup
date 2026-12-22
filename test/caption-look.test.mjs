import assert from "node:assert/strict";
import { test } from "node:test";
import { captionLookCss, captionsEnabled, normalizeCaptionLook } from "../lib/caption-look.mjs";

test("caption look: nothing set keeps the style's look", () => {
  assert.equal(normalizeCaptionLook(null), null);
  assert.equal(captionLookCss({}, "reel"), "");
  assert.equal(captionLookCss({ captionLook: null }, "paper-cut"), "");
});

test("caption look: bad values are cleaned, never passed into the video", () => {
  const look = normalizeCaptionLook({ font: "x; } body { display:none", text: "red", highlight: "#ABCDEF", outline: "#000" });
  assert.deepEqual(look, { font: "style", text: "#ffffff", highlight: "#abcdef", outline: "#000000" });
  const css = captionLookCss({ captionLook: { font: "</style><script>", text: "#ff0000" } }, "reel");
  assert.ok(!css.includes("<"), css);
});

test("caption look: chosen font and colours reach each format's captions", () => {
  const proj = { captionLook: { font: "impact", text: "#ff0000", highlight: "#00ff00", outline: "#0000ff" } };
  const reel = captionLookCss(proj, "reel");
  assert.match(reel, /@font-face \{ font-family: "Caption Font"; src: local\("Impact"\)/);
  assert.match(reel, /\.cap-line \{ font-family: "Caption Font"[^}]*color: #ff0000/);
  assert.match(reel, /is-hl \{ color: #00ff00/);
  assert.match(reel, /--style-outline: #0000ff/);
  assert.match(captionLookCss(proj, "ai-video"), /\.ai-cap-wrap[^{]*\{ font-family: "Caption Font"[^}]*color: #ff0000/);
  assert.match(captionLookCss(proj, "paper-cut"), /\.pc-cap-pill \{ font-family: "Caption Font"[^}]*#0000ff/);
});

test("caption look: 'style default' font changes colours only", () => {
  const css = captionLookCss({ captionLook: { font: "style", text: "#123456" } }, "paper-cut");
  assert.ok(!css.includes("font-family"), css);
  assert.ok(css.includes("#123456"));
});

test("caption look: Montserrat uses the bundled font, no system font lookup", () => {
  const css = captionLookCss({ captionLook: { font: "montserrat" } }, "ai-video");
  assert.ok(!css.includes("@font-face"), css);
  assert.ok(css.includes('font-family: "Montserrat"'), css);
});

test("captions are on unless the owner turned them off", () => {
  assert.equal(captionsEnabled({}), true);
  assert.equal(captionsEnabled({ captionsOff: false }), true);
  assert.equal(captionsEnabled({ captionsOff: true }), false);
});
