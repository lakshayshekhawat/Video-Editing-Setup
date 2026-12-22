import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

// Point all storage at a throwaway folder before any app module loads.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "reel-studio-test-"));
process.env.REEL_STUDIO_STORAGE = tmp;

const pages = await import("../lib/pages.mjs");
const projects = await import("../lib/projects.mjs");
const jobs = await import("../lib/jobs.mjs");
const media = await import("../lib/media.mjs");

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test("pages: create, validate, rename and delete", () => {
  const pg = pages.createPage({ name: "Fitness", handle: "@fit.daily", accent: "#ff3366", language: "hinglish", captionFooter: "#gym" });
  assert.match(pg.id, /^pg-/);
  assert.equal(pg.handle, "fit.daily");
  assert.equal(pg.accent, "#FF3366");
  assert.equal(pg.language, "hinglish");
  assert.throws(() => pages.createPage({ name: "fitness" }), /already exists/);
  assert.throws(() => pages.createPage({ name: "" }), /name/);
  assert.throws(() => pages.createPage({ name: "Bad", handle: "has space" }), /handles/);
  assert.throws(() => pages.createPage({ name: "Bad2", accent: "red" }), /Accent/);
  const renamed = pages.updatePage(pg.id, { name: "Fitness Main" });
  assert.equal(renamed.name, "Fitness Main");
  assert.equal(renamed.handle, "fit.daily", "fields not sent are kept");
  assert.equal(pages.updatePage("pg-missing", { name: "x" }), null);
  assert.equal(pages.deletePage(pg.id), true);
  assert.equal(pages.deletePage(pg.id), false);
  assert.equal(pages.listPages().length, 0);
});

test("pages: accent overrides only the style's accent", () => {
  const style = { id: "s", palette: { accent: "#FFD400", cardBg: "#FFFFFF" } };
  const branded = pages.applyPageBrand(style, { accent: "#123456" });
  assert.equal(branded.palette.accent, "#123456");
  assert.equal(branded.palette.cardBg, "#FFFFFF");
  assert.equal(style.palette.accent, "#FFD400", "original style untouched");
  assert.equal(pages.applyPageBrand(style, null), style);
  assert.equal(pages.applyPageBrand(style, { accent: "" }), style);
});

test("discard removes generated output and keeps the user's work", () => {
  const proj = projects.createProject({ title: "Discard me", format: "reel" });
  const dir = path.join(tmp, "projects", proj.id);
  fs.writeFileSync(path.join(dir, "renders", "draft-1.mp4"), "x");
  fs.mkdirSync(path.join(dir, "renders", "frames"), { recursive: true });
  fs.writeFileSync(path.join(dir, "renders", "frames", "f1.png"), "x");
  fs.writeFileSync(path.join(dir, "build", "index.html"), "x");
  fs.writeFileSync(path.join(dir, "plan.json"), "{}");
  fs.writeFileSync(path.join(dir, "media", "clip.mp4"), "keep");
  projects.saveProjectMeta(proj.id, {
    storyPrompt: "my script",
    status: "draft_ready",
    draftUrl: "/media/x",
    previewFrames: [{ url: "/f1" }],
    lineVoices: { 0: { mode: "record" } },
  });

  const { project, failed } = projects.discardGeneratedOutput(proj.id);
  assert.deepEqual(failed, []);
  assert.equal(project.status, "draft");
  assert.equal(project.draftUrl, null);
  assert.deepEqual(project.previewFrames, []);
  assert.equal(project.storyPrompt, "my script");
  assert.deepEqual(project.lineVoices, { 0: { mode: "record" } });
  assert.deepEqual(fs.readdirSync(path.join(dir, "renders")), []);
  assert.equal(fs.existsSync(path.join(dir, "plan.json")), false);
  assert.equal(fs.readFileSync(path.join(dir, "media", "clip.mp4"), "utf8"), "keep");
});

test("hasActiveJob sees queued and running jobs for a project only", async () => {
  const job = jobs.createJob("render", "proj-a", "r");
  assert.equal(jobs.hasActiveJob("proj-a"), true);
  assert.equal(jobs.hasActiveJob("proj-b"), false);
  await jobs.enqueueJob(job, async () => "ok");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(jobs.hasActiveJob("proj-a"), false);
});

test("clone text is split into sentence groups under the limit", () => {
  const long = `${"This is a sentence. ".repeat(30)}${"word ".repeat(80)}end.`;
  const parts = media.splitForClone(long, 200);
  assert.ok(parts.length > 3);
  for (const p of parts) assert.ok(p.length <= 201, `chunk too long: ${p.length}`);
  assert.equal(parts.join(" ").replace(/\s+/g, " "), long.replace(/\s+/g, " ").trim());
  assert.deepEqual(media.splitForClone("  "), []);
});

test("a deleted cloned voice fails clearly instead of switching to another voice", async () => {
  const out = path.join(tmp, "out.wav");
  await assert.rejects(
    media.synthesizeCharacterSpeech("Hello there.", out, { voiceId: "clone:does-not-exist" }),
    /cloned voice .* deleted/i,
  );
  assert.equal(fs.existsSync(out), false, "no substitute audio was written");
});
