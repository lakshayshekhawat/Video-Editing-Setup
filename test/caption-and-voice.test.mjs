import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "reel-studio-test-"));
process.env.REEL_STUDIO_STORAGE = tmp;

const cap = await import("../lib/post-caption.mjs");
const composer = await import("../lib/composer.mjs");
const projects = await import("../lib/projects.mjs");

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test("caption: at most 5 hashtags, footer tags count and are not repeated", () => {
  const out = cap.composeCaption({
    body: "Hook line #inline\nValue line",
    hashtags: ["#ai", "claudecode", "#AI", "#coding", "#agents", "#devtools", "#extra"],
    footer: "Follow @me\n#ai #builder",
  });
  const tags = cap.extractHashtags(out);
  assert.equal(tags.length, 5, out);
  assert.equal(tags.filter((t) => t.toLowerCase() === "#ai").length, 1, "no duplicate tags");
  assert.ok(out.endsWith("Follow @me\n#ai #builder"), "footer kept as written, at the end");
  assert.ok(!out.includes("#inline"), "tags inside the body are dropped");
});

test("caption: only replaced when the owner hasn't written their own", () => {
  const footer = "#builder";
  assert.equal(cap.captionIsReplaceable({ current: "", footer }), true);
  assert.equal(cap.captionIsReplaceable({ current: "\n\n#builder", footer }), true, "footer-only new project");
  assert.equal(cap.captionIsReplaceable({ current: "auto text", lastAuto: "auto  text", footer }), true);
  assert.equal(cap.captionIsReplaceable({ current: "my own words", lastAuto: "auto text", footer }), false);
  assert.equal(cap.nextCaptionFields({ project: { postCaption: "mine", lastAutoCaption: "auto" }, ai: { postCaption: "new" } }), null);
});

test("caption: AI caption fills in; no AI caption keeps an existing auto one", () => {
  const first = cap.nextCaptionFields({ project: { postCaption: "" }, ai: { postCaption: "Hook\nCTA?", hashtags: ["#a", "#b"] } });
  assert.match(first.postCaption, /^Hook\nCTA\?\n\n#a #b$/);
  assert.equal(first.lastAutoCaption, first.postCaption);
  const kept = cap.nextCaptionFields({ project: { postCaption: first.postCaption, lastAutoCaption: first.postCaption }, ai: {} });
  assert.equal(kept, null, "offline plan does not replace a good AI caption");
  const fresh = cap.nextCaptionFields({
    project: { postCaption: first.postCaption, lastAutoCaption: first.postCaption, lastAutoCaptionSource: "old idea" },
    ai: {},
    idea: "A brand new idea. Totally different.",
  });
  assert.ok(fresh && fresh.postCaption.startsWith("A brand new idea."), "a new idea gets a fresh caption");
  const offline = cap.nextCaptionFields({ project: { postCaption: "" }, ai: null, idea: "Agents that talk. They ping you when stuck." });
  assert.ok(offline.postCaption.startsWith("Agents that talk."));
  assert.ok(cap.extractHashtags(offline.postCaption).length <= 5);
});

test("voice: only AI voice modes wait for the draft", () => {
  assert.equal(composer.voiceIsDeferred("tts"), true);
  assert.equal(composer.voiceIsDeferred("hybrid"), true);
  assert.equal(composer.voiceIsDeferred("voiceover"), false);
  assert.equal(composer.voiceIsDeferred("talking"), false);
  assert.equal(composer.voiceIsDeferred("music"), false);
});

test("progress: scaled steps never go backwards", () => {
  const seen = [];
  const log = composer.scaledLog((_m, pct) => seen.push(pct), 45, 100);
  log("a", 0);
  log("b", 15);
  log("c", 100);
  assert.deepEqual(seen, [45, 53, 100]);
});

test("discard clears the pending-voice flag and the saved raw plan", () => {
  const p = projects.createProject({ title: "Voice test", format: "paper-cut" });
  projects.saveProjectMeta(p.id, { voicePending: true });
  const dir = projects.getProject(p.id).dir;
  fs.writeFileSync(path.join(dir, "raw-plan.json"), "{}");
  const { project } = projects.discardGeneratedOutput(p.id);
  assert.equal(project.voicePending, false);
  assert.equal(fs.existsSync(path.join(dir, "raw-plan.json")), false);
});

test("render: an old project without the flag renders without re-making voice", async () => {
  const p = projects.createProject({ title: "Old project", format: "paper-cut" });
  // No build yet and no voicePending flag: must fail with the normal 'preview first' message, not try voice.
  await assert.rejects(
    composer.renderConfirmedReel({ projectId: p.id, log: () => {} }),
    /preview the 4 key frames first/,
  );
});
