import assert from "node:assert/strict";
import { test } from "node:test";
import { checkRequest } from "../lib/security.mjs";

const PORT = 4173;
const own = { host: "127.0.0.1:4173" };
const req = (method, pathname, headers) => checkRequest({ method, pathname, headers: { ...own, ...headers } }, PORT);

test("app's own page calls are allowed", () => {
  assert.ok(req("POST", "/api/config", { origin: "http://127.0.0.1:4173", "sec-fetch-site": "same-origin" }).ok);
  assert.ok(req("GET", "/api/projects", { "sec-fetch-site": "same-origin" }).ok);
  assert.ok(req("PUT", "/api/projects/x/upload", { origin: "http://localhost:4173", host: "localhost:4173" }).ok);
});

test("typing the URL or using curl is allowed", () => {
  assert.ok(req("GET", "/", { "sec-fetch-site": "none", "sec-fetch-mode": "navigate" }).ok);
  assert.ok(req("DELETE", "/api/projects/x", {}).ok);
});

test("another website cannot write or call the API", () => {
  assert.equal(req("POST", "/api/config", { origin: "https://evil.example" }).ok, false);
  assert.equal(req("DELETE", "/api/projects/x", { "sec-fetch-site": "cross-site" }).ok, false);
  assert.equal(req("GET", "/api/config", { "sec-fetch-site": "cross-site", "sec-fetch-mode": "cors" }).ok, false);
  assert.equal(req("POST", "/api/config", { origin: "null" }).ok, false);
  assert.equal(req("POST", "/api/config", { origin: "http://127.0.0.1:9999" }).ok, false);
});

test("another website cannot embed your media", () => {
  assert.equal(req("GET", "/media/projects/p/renders/final.mp4", { "sec-fetch-site": "cross-site", "sec-fetch-mode": "no-cors" }).ok, false);
});

test("a link from another site may open the studio page itself", () => {
  assert.ok(req("GET", "/", { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" }).ok);
});

test("DNS rebinding (foreign Host header) is blocked", () => {
  assert.equal(req("GET", "/api/config", { host: "evil.example:4173" }).ok, false);
  assert.equal(req("GET", "/", { host: "" }).ok, false);
});
