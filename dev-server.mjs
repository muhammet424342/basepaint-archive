// Local development only. Serves public/ and routes /api/* to the serverless handlers
// so the app can be exercised end to end without the hosting provider's CLI.
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const PUBLIC = join(root, "public");
const PORT = Number(process.env.PORT || 3000);

// Minimal .env loader so a local run matches the deployed configuration.
try {
  const raw = await readFile(join(root, ".env"), "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    const value = match[2].trim().replace(/^["']|["']$/g, "");
    if (process.env[match[1]] === undefined) process.env[match[1]] = value;
  }
} catch (_) { /* no .env: fall back to real environment variables */ }

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml"
};

function shim(res) {
  return {
    setHeader: (name, value) => res.setHeader(name, value),
    status(code) {
      res.statusCode = code;
      return {
        json: (body) => {
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.end(JSON.stringify(body));
        },
        end: (body) => res.end(body)
      };
    }
  };
}

const handlers = new Map();
async function handlerFor(name) {
  if (!handlers.has(name)) handlers.set(name, (await import(`./api/${name}.js`)).default);
  return handlers.get(name);
}

createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  if (url.pathname.startsWith("/api/")) {
    const name = url.pathname.slice(5).replace(/[^a-z0-9_-]/gi, "");

    // USE_FIXTURES=1 serves a captured response so the interface can be worked on
    // without network access or an OpenSea key. Never used by the deployed app.
    if (process.env.USE_FIXTURES === "1") {
      try {
        const fixture = await readFile(join(root, "tests", "fixtures", `${name}.json`), "utf8");
        res.setHeader("content-type", "application/json; charset=utf-8");
        return res.end(fixture);
      } catch (_) { /* no fixture for this route: fall through to the real handler */ }
    }

    try {
      const handler = await handlerFor(name);
      const query = Object.fromEntries(url.searchParams.entries());
      await handler({ method: req.method, query }, shim(res));
    } catch (error) {
      console.error(`[dev] /api/${name}`, error);
      res.statusCode = 500;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ error: "handler_failed", detail: String(error?.message || error) }));
    }
    return;
  }

  const requested = url.pathname === "/" ? "/index.html" : url.pathname;
  const filePath = join(PUBLIC, normalize(requested).replace(/^(\.\.[/\\])+/, ""));
  if (!filePath.startsWith(PUBLIC)) { res.statusCode = 403; return res.end("forbidden"); }

  try {
    const info = await stat(filePath);
    if (!info.isFile()) throw new Error("not a file");
    res.setHeader("content-type", TYPES[extname(filePath)] || "application/octet-stream");
    res.end(await readFile(filePath));
  } catch (_) {
    res.statusCode = 404;
    res.end("not found");
  }
}).listen(PORT, () => console.log(`dev server on http://localhost:${PORT}`));
