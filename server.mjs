/**
 * OMOGGLE — zero-dependency static server.
 *
 * Serves the app on localhost so getUserMedia has a secure context and the
 * vendored MediaPipe runtime / model can load with correct MIME types.
 * No upload, no external request, no build step.
 */

import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)));
const PORT = Number(process.env.PORT) || 5173;
const HOST = process.env.HOST || "127.0.0.1";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".task": "application/octet-stream",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ico": "image/x-icon",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...headers,
  });
  res.end(body);
}

function securityHeaders() {
  return {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Permissions-Policy": "camera=(self), microphone=(), geolocation=()",
  };
}

function fileHeaders(ext, size, mtime) {
  const cacheable = [".wasm", ".task", ".woff2", ".woff", ".jpg", ".jpeg", ".png", ".webp", ".svg"];
  const cache = cacheable.includes(ext) ? "public, max-age=86400" : "no-cache";
  return {
    "Content-Type": MIME[ext] || "application/octet-stream",
    "Content-Length": size,
    "Cache-Control": cache,
    "Last-Modified": mtime.toUTCString(),
    ...securityHeaders(),
  };
}

function parseRange(value, size) {
  if (!value || !value.startsWith("bytes=")) return null;
  const [startRaw, endRaw] = value.slice(6).split(",")[0].split("-");
  let start = Number(startRaw);
  let end = Number(endRaw);
  if (!Number.isFinite(start)) start = 0;
  if (!Number.isFinite(end) || end >= size) end = size - 1;
  if (start < 0 || start >= size || start > end) return null;
  return { start, end };
}

const server = createServer(async (req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    send(res, 405, "Method not allowed", { Allow: "GET, HEAD" });
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
  } catch {
    send(res, 400, "Bad request");
    return;
  }

  if (pathname === "/favicon.ico") {
    res.writeHead(204, { "Cache-Control": "no-cache" });
    res.end();
    return;
  }

  let relative = normalize(pathname).replace(/^([/\\])+/, "");
  if (!relative || relative.endsWith(sep)) relative = join(relative, "index.html");
  if (relative === "index.html" || relative === "") relative = "index.html";

  const filePath = resolve(ROOT, relative);
  if (filePath !== ROOT && !filePath.startsWith(ROOT + sep)) {
    send(res, 403, "Forbidden");
    return;
  }

  let info;
  try {
    info = await stat(filePath);
  } catch {
    send(res, 404, "Not found");
    return;
  }

  if (info.isDirectory()) {
    res.writeHead(301, { Location: `${pathname.replace(/\/?$/, "/")}index.html` });
    res.end();
    return;
  }

  const ext = extname(filePath).toLowerCase();
  const range = parseRange(req.headers.range, info.size);
  const headers = fileHeaders(ext, info.size, info.mtime);

  if (range) {
    res.writeHead(206, {
      ...headers,
      "Content-Length": range.end - range.start + 1,
      "Content-Range": `bytes ${range.start}-${range.end}/${info.size}`,
      "Accept-Ranges": "bytes",
    });
    if (req.method === "HEAD") res.end();
    else createReadStream(filePath, { start: range.start, end: range.end }).pipe(res);
    return;
  }

  res.writeHead(200, { ...headers, "Accept-Ranges": "bytes" });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  const stream = createReadStream(filePath);
  stream.on("error", () => {
    if (!res.headersSent) send(res, 500, "Read error");
    else res.destroy();
  });
  stream.pipe(res);
});

server.listen(PORT, HOST, () => {
  console.log("");
  console.log("  OMOGGLE — MOG BATTLE SYSTEM");
  console.log(`  http://localhost:${PORT}`);
  console.log("  local only · camera stays on this device");
  console.log("  press Ctrl+C to stop");
  console.log("");
});
