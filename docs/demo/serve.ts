// Opens the demo page on this machine only: npx tsx docs/demo/serve.ts [port]
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = resolve(fileURLToPath(new URL(".", import.meta.url)));
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".json": "application/json", ".mp4": "video/mp4" };
const port = Number(process.argv[2] ?? 4190);

createServer((request, response) => {
  const { pathname } = new URL(request.url ?? "/", "http://127.0.0.1");
  const file = resolve(HERE, `.${pathname === "/" ? "/index.html" : pathname}`);
  const type = TYPES[extname(file)];
  if (!type || !file.startsWith(HERE + sep) || !existsSync(file) || !statSync(file).isFile()) {
    response.writeHead(404).end("Not found");
    return;
  }
  response.writeHead(200, { "content-type": type });
  createReadStream(file).pipe(response);
}).listen(port, "127.0.0.1", () => console.log(`The demo is on http://127.0.0.1:${port}`));

if (!existsSync(resolve(HERE, "data/index.json"))) console.log("No recordings yet. Make them with: npx tsx docs/demo/record.ts");
