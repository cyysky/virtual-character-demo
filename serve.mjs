// Small static file server. HOSTS and PORT can be set; any other web server works too.
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
const root = import.meta.dirname, port = +(process.env.PORT ?? 3220);
const hosts = (process.env.HOSTS ?? "127.0.0.1").split(",");
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json", ".mp3": "audio/mpeg", ".rig": "application/octet-stream" };

async function serve(req, res) {
  const end = (code) => res.writeHead(code).end();
  if (req.method !== "GET" && req.method !== "HEAD") return end(405);
  let p;
  try { p = path.posix.normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)); } catch { return end(400); }
  if (p === "/") p = "/index.html";
  // Only the page itself is public, not .git, sources or tools.
  if (!/^\/(index\.html|avatar\.js|assets\/[\w./-]+)$/.test(p) || p.includes("..")) return end(404);
  const file = path.join(root, p), s = await stat(file).catch(() => null);
  if (!s?.isFile()) return end(404);
  const etag = `"${s.size.toString(36)}-${Math.round(s.mtimeMs).toString(36)}"`;
  // The browser keeps every file and only asks whether it changed.
  const head = { "Content-Type": types[path.extname(p)] ?? "application/octet-stream", "Cache-Control": "no-cache", ETag: etag };
  if (req.headers["if-none-match"] === etag) return res.writeHead(304, head).end();
  res.writeHead(200, { ...head, "Content-Length": s.size });
  if (req.method === "HEAD") return res.end();
  createReadStream(file).on("error", () => res.destroy()).pipe(res);
}

for (const host of hosts) {
  const server = http.createServer((q, r) => void serve(q, r)), listen = () => server.listen(port, host);
  let said = false;
  server.on("listening", () => { said = false; console.log(`http://${host}:${port}`); });
  // A VPN address can appear after this starts, so keep trying.
  server.on("error", (e) => { if (!said) { said = true; console.error(`Waiting for ${host}: ${e.message}`); } setTimeout(listen, 5000); });
  listen();
}
