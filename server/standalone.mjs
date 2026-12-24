// Serves the built app plus the relay on one port: npm run build && npm run relay
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { relay } from "./relay.mjs";

const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist");
const port = Number(process.env.PORT ?? 8787);
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".woff2": "font/woff2" };

http
  .createServer((req, res) => {
    const { pathname } = new URL(req.url ?? "/", "http://localhost");
    if (pathname === "/relay") return relay(req, res);
    let file;
    try {
      file = path.join(dist, path.normalize(decodeURIComponent(pathname)));
    } catch {
      res.writeHead(400);
      return res.end();
    }
    const wanted = pathname !== "/" && file.startsWith(dist + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile() ? file : path.join(dist, "index.html");
    if (!fs.existsSync(wanted)) {
      res.writeHead(404, { "content-type": "text/plain" });
      return res.end("Run `npm run build` first.");
    }
    res.writeHead(200, { "content-type": types[path.extname(wanted)] ?? "application/octet-stream" });
    fs.createReadStream(wanted).pipe(res);
  })
  .listen(port, "127.0.0.1", () => console.log(`Weft: http://127.0.0.1:${port}`));
