import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("./fixtures/", import.meta.url));
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
};

export async function startServer(): Promise<{ origin: string; close: () => Promise<void> }> {
  const server: Server = createServer(async (req, res) => {
    let name = (req.url ?? "/").split("?")[0]!.replace(/^\/+/, "") || "index.html";
    // /redir sends the browser elsewhere; /auth is good.html behind a cookie or a header.
    if (name === "redir") return void res.writeHead(302, { location: "/good.html" }).end();
    if (name === "auth") {
      const allowed = req.headers.cookie?.includes("session=ok") || req.headers["x-test-auth"] === "yes";
      if (!allowed) return void res.writeHead(401).end("sign in first");
      name = "good.html";
    }
    try {
      const body = await readFile(join(ROOT, name));
      res.writeHead(200, { "content-type": TYPES[extname(name)] ?? "application/octet-stream" });
      res.end(body);
    } catch {
      res.writeHead(404).end("not found");
    }
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
