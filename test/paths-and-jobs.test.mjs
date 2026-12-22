import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { createJob, enqueueJob, getJob } from "../lib/jobs.mjs";
import { safeJoin, sanitizeSlug } from "../lib/paths.mjs";

test("safeJoin keeps paths inside the base folder", () => {
  const base = path.resolve("storage-test-base");
  assert.equal(safeJoin(base, "a", "b.mp4"), path.join(base, "a", "b.mp4"));
  assert.throws(() => safeJoin(base, "..", "secret.txt"), /outside/);
  assert.throws(() => safeJoin(base, "a", "..", "..", "x"), /outside/);
  assert.throws(() => safeJoin(base, path.resolve("/elsewhere")), /outside/);
});

test("sanitizeSlug strips unsafe characters", () => {
  assert.equal(sanitizeSlug("../../Etc Passwd!"), "etc-passwd");
  assert.equal(sanitizeSlug("***", "fallback"), "fallback");
});

test("job queue runs jobs one at a time and records results and errors", async () => {
  let running = 0;
  let maxRunning = 0;
  const work = async () => {
    running++;
    maxRunning = Math.max(maxRunning, running);
    await new Promise((r) => setTimeout(r, 20));
    running--;
    return "ok";
  };
  const a = enqueueJob(createJob("t", "x", "a"), work);
  const b = enqueueJob(createJob("t", "x", "b"), async () => {
    throw new Error("boom");
  });
  const c = enqueueJob(createJob("t", "x", "c"), work);
  const deadline = Date.now() + 2000;
  while (getJob(c.id).status !== "done" && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));

  assert.equal(maxRunning, 1);
  assert.equal(getJob(a.id).result, "ok");
  assert.equal(getJob(b.id).status, "error");
  assert.equal(getJob(b.id).error, "boom");
  assert.equal(getJob(c.id).status, "done");
});
