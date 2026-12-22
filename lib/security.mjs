/**
 * Request guard for the local server.
 *
 * Blocks two attacks that work against any app listening on 127.0.0.1:
 *  - Cross-site requests: another website open in the browser sending
 *    POST/PUT/DELETE (or reading /api) to http://127.0.0.1:<port>.
 *  - DNS rebinding: an attacker domain re-pointed at 127.0.0.1, which
 *    arrives with a foreign Host header.
 * Requests with no Origin / Sec-Fetch-Site (curl, scripts) stay allowed.
 */

export function allowedHosts(port) {
  return new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
}

export function checkRequest({ method = "GET", pathname = "/", headers = {} }, port) {
  const hosts = allowedHosts(port);
  const host = String(headers.host || "").toLowerCase();
  if (!hosts.has(host)) return { ok: false, reason: "Unexpected Host header" };

  const origin = headers.origin ? String(headers.origin).toLowerCase() : "";
  if (origin && origin !== "null") {
    let originHost = "";
    try {
      originHost = new URL(origin).host;
    } catch {
      return { ok: false, reason: "Malformed Origin header" };
    }
    if (!hosts.has(originHost)) return { ok: false, reason: "Cross-origin request blocked" };
  } else if (origin === "null") {
    return { ok: false, reason: "Opaque origin blocked" };
  }

  const site = headers["sec-fetch-site"] ? String(headers["sec-fetch-site"]).toLowerCase() : "";
  const mode = headers["sec-fetch-mode"] ? String(headers["sec-fetch-mode"]).toLowerCase() : "";
  const isRead = method === "GET" || method === "HEAD";
  // Only a plain page visit (e.g. clicking a link to the studio) may come from
  // another site; API calls, writes and embedded media must come from the app itself.
  const isPageVisit = isRead && mode === "navigate" && !pathname.startsWith("/api/") && !pathname.startsWith("/media/");
  if (site && site !== "same-origin" && site !== "none" && !isPageVisit) {
    return { ok: false, reason: "Cross-site request blocked" };
  }
  return { ok: true };
}
