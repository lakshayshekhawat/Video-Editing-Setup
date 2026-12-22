import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "reel-studio-test-"));
process.env.REEL_STUDIO_STORAGE = tmp;
const pr = await import("../lib/pronunciation.mjs");
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test("list: parse, skip comments and bad lines, save and load", () => {
  const e = pr.parsePronunciationText("hook.sh = hook dot S H\n# note\nno equals here\n = empty\nClaude Code = Clawd Code");
  assert.deepEqual(e, [{ word: "hook.sh", say: "hook dot S H" }, { word: "Claude Code", say: "Clawd Code" }]);
  pr.savePronunciations(e);
  assert.deepEqual(pr.loadPronunciations(), e);
});

test("built-in rules read code-style words aloud", () => {
  const out = pr.applyPronunciations("Edit ~/.claude/hooks/notify.sh on permission_prompt via the CLI, ping @fat.fry and notifyUser.", []);
  assert.equal(out, "Edit home slash dot claude slash hooks slash notify dot S H on permission prompt via the C.L.I., ping at fat fry and notify User.");
  assert.equal(pr.applyPronunciations("Use APIs and/or AI.", []), "Use A.P.I.s and or A.I.");
});

test("owner's list wins over built-in rules, whole words only, any case", () => {
  const list = [{ word: "hook.sh", say: "hook script" }, { word: "hook", say: "HOOK" }, { word: "CLI", say: "command line" }];
  assert.equal(pr.applyPronunciations("Run hook.sh, then the cli. Hooks stay.", list), "Run hook script, then the command line. Hooks stay.");
});
