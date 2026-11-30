// Serves the test page on http://localhost:5173 (an allowed Cognito callback).
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
const root = new URL("..", import.meta.url).pathname;
const map = { "/vendor-cognito/": `${root}../aerobeat-web-vendor-cognito/src/`, "/src/": `${root}src/` };
createServer(async (req, res) => {
  const path = new URL(req.url, "http://x").pathname;
  let file = `${root}testpage/index.html`;
  for (const [p, d] of Object.entries(map)) if (path.startsWith(p)) file = d + path.slice(p.length);
  try { const body = await readFile(file); res.writeHead(200, { "content-type": file.endsWith(".js") ? "text/javascript" : "text/html" }); res.end(body); }
  catch { res.writeHead(404); res.end(); }
}).listen(Number(process.env.PORT ?? 5173), "127.0.0.1", () => console.log("http://localhost:5173"));
