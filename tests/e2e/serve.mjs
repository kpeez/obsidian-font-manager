import esbuild from "esbuild";
import { createReadStream, existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..");

// Bundle the harness entry first so a missing or broken settings view
// fails startup instead of serving a stale page.
await esbuild.build({
  entryPoints: [path.join(here, "harness-entry.ts")],
  bundle: true,
  format: "iife",
  outfile: path.join(here, ".harness.bundle.js"),
  target: "es2022",
  logLevel: "info"
});

const FONT_CANDIDATES = [
  "/System/Library/Fonts/Supplemental/Arial.ttf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
  "/usr/share/fonts/TTF/DejaVuSans.ttf"
];

const testFontPath = FONT_CANDIDATES.find((candidate) => existsSync(candidate));
if (testFontPath === undefined) {
  process.stderr.write(
    `serve.mjs: no test font found. Tried: ${FONT_CANDIDATES.join(", ")}\n`
  );
  process.exit(1);
}

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".ttf": "font/ttf"
};

const server = createServer((request, response) => {
  void (async () => {
    try {
      const url = new URL(request.url ?? "/", "http://127.0.0.1:4173");
      let pathname;
      try {
        pathname = decodeURIComponent(url.pathname);
      } catch {
        response.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
        response.end("Bad request");
        return;
      }

      if (pathname === "/test-font.ttf") {
        response.writeHead(200, {
          "Content-Type": "font/ttf",
          "Cache-Control": "no-store"
        });
        createReadStream(testFontPath).pipe(response);
        return;
      }

      const relative = pathname.replace(/^\/+/, "");
      const filePath = path.resolve(root, relative);
      if (filePath !== root && !filePath.startsWith(root + path.sep)) {
        response.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
        response.end("Forbidden");
        return;
      }

      let stats;
      try {
        stats = await stat(filePath);
      } catch {
        response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        response.end("Not found");
        return;
      }
      if (!stats.isFile()) {
        response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        response.end("Not found");
        return;
      }

      const extension = path.extname(filePath).toLowerCase();
      response.writeHead(200, {
        "Content-Type": MIME_TYPES[extension] ?? "application/octet-stream",
        "Cache-Control": "no-store",
        "Content-Length": stats.size
      });
      createReadStream(filePath).pipe(response);
    } catch {
      if (!response.headersSent) {
        response.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      }
      response.end("Internal server error");
    }
  })();
});

server.listen(4173, "127.0.0.1", () => {
  process.stdout.write(`serve.mjs: serving ${root} at http://127.0.0.1:4173\n`);
});
