// The Weft relay: forwards browser requests to an inference server on this
// machine or elsewhere, so no CORS setup is needed. Used by the Vite dev server
// (as middleware) and by server/standalone.mjs.
//
// It can reach any http(s) URL the user configures, so it must only ever answer
// the Weft page itself. Two checks ensure that: the Host must be a loopback name
// (stops DNS rebinding) and the Origin, when sent, must match it (stops other
// sites). The x-weft-target header also forces a CORS preflight, which we refuse.
import http from "node:http";
import https from "node:https";

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

/** @param {http.IncomingMessage} req */
export function isTrusted(req) {
  const host = req.headers.host ?? "";
  if (!LOOPBACK.test(host)) return false;
  const origin = req.headers.origin;
  if (origin === undefined) return req.headers["sec-fetch-site"] === undefined || req.headers["sec-fetch-site"] === "same-origin";
  return origin === `http://${host}` || origin === `https://${host}`;
}

const fail = (res, status, message) => {
  if (res.headersSent) return res.destroy();
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: { message } }));
};

/** @param {http.IncomingMessage} req @param {http.ServerResponse} res */
export function relay(req, res) {
  if (!isTrusted(req)) return fail(res, 403, "The relay only answers the Weft page on this machine.");
  let target;
  try {
    target = new URL(String(req.headers["x-weft-target"]));
  } catch {
    return fail(res, 400, "Missing or invalid x-weft-target header.");
  }
  if (target.protocol !== "http:" && target.protocol !== "https:") return fail(res, 400, "Only http and https targets are supported.");
  if (req.method !== "GET" && req.method !== "POST") return fail(res, 405, "Method not allowed.");

  const headers = { accept: req.headers.accept ?? "*/*" };
  for (const h of ["content-type", "content-length", "authorization"]) if (req.headers[h]) headers[h] = req.headers[h];
  const key = process.env.WEFT_API_KEY;
  if (key && !headers.authorization) headers.authorization = `Bearer ${key}`;

  const upstream = (target.protocol === "https:" ? https : http).request(target, { method: req.method, headers }, (up) => {
    res.writeHead(up.statusCode ?? 502, { "content-type": up.headers["content-type"] ?? "application/octet-stream", "cache-control": "no-store", "x-accel-buffering": "no" });
    res.flushHeaders();
    up.on("error", () => res.destroy());
    up.pipe(res);
  });
  upstream.setNoDelay(true);
  upstream.on("error", (e) => {
    const why = e.code === "ECONNREFUSED" ? "nothing is listening there" : e.message || e.code;
    fail(res, 502, `Could not reach ${target.origin}: ${why}.`);
  });
  // The browser aborted (pause, stop, or a cancelled fork): stop the model too.
  res.on("close", () => upstream.destroy());
  req.pipe(upstream);
}
