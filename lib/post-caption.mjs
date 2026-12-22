// Auto-filled Instagram post caption (the text the owner pastes when posting).
// The caption rides along with AI calls the app already makes (script + plan); no extra Gemini call.

// Instagram allows at most 5 hashtags per post or Reel (since 18 Dec 2025).
export const MAX_HASHTAGS = 5;

// Appended to planner / script prompts so the same JSON answer carries the caption.
export const CAPTION_PROMPT_SNIPPET = `
Also include two extra top-level JSON fields for the Instagram post caption (what the creator pastes under the post):
- "postCaption": 2-4 short lines written in the creator's voice and in the requested language. Line 1 is a scroll-stopping hook (not the same words as the title). Then one or two lines of value from the script. End with one question or call to action that invites comments or saves. No hashtags inside it. No claims, numbers or results that are not in the idea or script. At most 2 emoji.
- "hashtags": exactly ${MAX_HASHTAGS} specific hashtags people would really search for this topic, mixing niche and broader ones, each starting with #, no spaces. Instagram allows only ${MAX_HASHTAGS}.`;

const HASHTAG_RE = /#[\p{L}\p{N}_]+/gu;

export function extractHashtags(text) {
  return String(text || "").match(HASHTAG_RE) || [];
}

function cleanTag(t) {
  const core = String(t || "").replace(/^#+/, "").replace(/[^\p{L}\p{N}_]/gu, "");
  return core ? `#${core}` : "";
}

/**
 * Builds the caption from the AI's body + hashtags and the page's footer.
 * The footer is kept as written; its hashtags count toward the 5-tag cap, and duplicates are dropped.
 */
export function composeCaption({ body = "", hashtags = [], footer = "" }) {
  const footerText = String(footer || "").trim();
  const seen = new Set(extractHashtags(footerText).map((t) => t.toLowerCase()));
  const cleanBody = String(body || "").replace(HASHTAG_RE, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const room = Math.max(0, MAX_HASHTAGS - seen.size);
  const tags = [];
  for (const raw of Array.isArray(hashtags) ? hashtags : String(hashtags || "").split(/[\s,]+/)) {
    const t = cleanTag(raw);
    if (!t || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    tags.push(t);
    if (tags.length >= room) break;
  }
  return [cleanBody, tags.join(" "), footerText].filter(Boolean).join("\n\n");
}

/**
 * True when the caption box holds nothing the owner wrote: empty, only the page footer,
 * or exactly the last caption the app filled in. Only then may the app replace it.
 */
export function captionIsReplaceable({ current = "", lastAuto = "", footer = "" }) {
  const norm = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const cur = norm(current);
  if (!cur) return true;
  if (footer && cur === norm(footer)) return true;
  if (lastAuto && cur === norm(lastAuto)) return true;
  return false;
}

/** Simple caption when no AI answered: hook from the idea/script, a CTA, and tags from key words. */
// Removes speaker labels ("Me:", "Narrator:") and [stage directions] from a script.
function plainScript(text) {
  return String(text || "")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\bslide\s*\d+(\s*\([^)]*\))?\s*:/gi, " ")
    .replace(/^\s*(me|narrator|claude|lakshay|announcement)\s*:/gim, " ");
}

export function buildOfflineCaption({ idea = "", script = "", title = "" }) {
  idea = plainScript(idea);
  script = plainScript(script);
  const source = String(idea || script || title || "").replace(/\s+/g, " ").trim();
  const sentences = source.split(/(?<=[.!?])\s+/).filter(Boolean);
  const hook = (sentences[0] || title || "").slice(0, 160);
  const second = sentences[1] ? sentences[1].slice(0, 180) : "";
  const body = [hook, second, "Save this for later and tell me in the comments what you'd try first."].filter(Boolean).join("\n");
  const stop = new Set(
    ("the a an and or but if then so to of in on for with my your our this that it is are was be i you we they me just like how what when why from at as by not do did does have has had will can get got " +
      "would could should there their them these those about which while where also need needs want wants some here into more most only every each than very really thing things stuff make makes made " +
      "going still even much many over under again been being because before after other others something someone anyone everything nothing always never maybe well right yeah okay pending require requires " +
      "slide slides question questions said says tell told know think thought time today first last next post reel video comment comments save follow narrator claude lakshay announcement").split(" "),
  );
  const counts = new Map();
  for (const w of `${title} ${title} ${idea} ${script}`.toLowerCase().match(/[a-z][a-z0-9]{3,}/g) || []) {
    if (!stop.has(w)) counts.set(w, (counts.get(w) || 0) + 1);
  }
  const hashtags = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, MAX_HASHTAGS).map(([w]) => `#${w}`);
  return { body, hashtags };
}

/**
 * Decides the new caption fields for a project, or null to leave the owner's caption alone.
 * `ai` is any object that may carry postCaption + hashtags (a Gemini/Ollama JSON answer).
 */
export function nextCaptionFields({ project, footer = "", ai = null, idea = "", script = "", title = "" }) {
  if (!captionIsReplaceable({ current: project?.postCaption, lastAuto: project?.lastAutoCaption, footer })) return null;
  let body = String(ai?.postCaption || "").trim();
  let hashtags = ai?.hashtags;
  // No AI caption this time, and one is already filled in for the same idea/script: keep it
  // rather than swap in a weaker offline one. A new idea or script gets a fresh caption.
  const source = String(`${idea}\n${script}`).replace(/\s+/g, " ").trim().slice(0, 4000);
  if (!body && String(project?.lastAutoCaption || "").trim() && (!project?.lastAutoCaptionSource || project.lastAutoCaptionSource === source)) return null;
  if (!body) {
    const off = buildOfflineCaption({ idea, script, title });
    body = off.body;
    if (!Array.isArray(hashtags) || !hashtags.length) hashtags = off.hashtags;
  }
  if (!Array.isArray(hashtags) || !hashtags.length) hashtags = extractHashtags(ai?.postCaption);
  const caption = composeCaption({ body, hashtags, footer });
  return { postCaption: caption, lastAutoCaption: caption, lastAutoCaptionSource: source };
}
