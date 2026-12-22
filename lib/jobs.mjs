import crypto from "node:crypto";

const jobs = new Map();
let renderChain = Promise.resolve();

export function createJob(type, targetId, label) {
  const id = crypto.randomUUID().slice(0, 12);
  const job = {
    id,
    type,
    targetId,
    label,
    status: "queued", // queued | running | done | error
    progress: 0,
    stage: "Waiting in queue...",
    logs: [],
    result: null,
    error: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  jobs.set(id, job);
  return job;
}

export function getJob(id) {
  return jobs.get(id) || null;
}

export function listJobs() {
  return Array.from(jobs.values()).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 30);
}

export function hasActiveJob(targetId) {
  for (const job of jobs.values()) {
    if (job.targetId === targetId && (job.status === "queued" || job.status === "running")) return true;
  }
  return false;
}

export function updateJob(id, patch) {
  const job = jobs.get(id);
  if (!job) return null;
  Object.assign(job, patch, { updatedAt: new Date().toISOString() });
  return job;
}

export function appendJobLog(id, message, progress = null, stage = null) {
  const job = jobs.get(id);
  if (!job) return;
  const line = `[${new Date().toLocaleTimeString("en-US", { hour12: false })}] ${message}`;
  job.logs.push(line);
  if (job.logs.length > 200) job.logs.shift();
  if (typeof progress === "number") job.progress = Math.max(0, Math.min(100, Math.round(progress)));
  if (stage) job.stage = stage;
  job.updatedAt = new Date().toISOString();
}

/**
 * Enqueue heavy jobs sequentially so the 7.4 GB RAM machine only runs one render at a time.
 */
export function enqueueJob(job, runner) {
  renderChain = renderChain
    .catch(() => {})
    .then(async () => {
      updateJob(job.id, { status: "running", progress: 2, stage: "Starting..." });
      try {
        const result = await runner({
          log: (msg, pct, stage) => appendJobLog(job.id, msg, pct, stage),
        });
        updateJob(job.id, {
          status: "done",
          progress: 100,
          stage: "Completed",
          result,
        });
      } catch (err) {
        const msg = err?.message || String(err);
        appendJobLog(job.id, `Failed: ${msg}`);
        updateJob(job.id, {
          status: "error",
          stage: "Failed",
          error: msg,
        });
      }
    });
  return job;
}
