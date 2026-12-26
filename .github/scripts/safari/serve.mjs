// The built site from a folder, with its own headers, a probe before everything else in every page, and a way to ask
// the page that is open: ask(function, argument). The page fetches what is asked by itself, so any browser will do.
import { readFileSync } from "node:fs";
import { access, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".avif": "image/avif", ".woff2": "font/woff2", ".json": "application/json", ".txt": "text/plain; charset=utf-8", ".xml": "application/xml", ".md": "text/markdown; charset=utf-8", ".mp4": "video/mp4", ".webm": "video/webm", ".gif": "image/gif", ".data": "text/x-script; charset=utf-8" };
export async function serve(folder, port = 0) {
  const root = resolve(folder);
  const policy = /Content-Security-Policy: (default-src[^\n]*)/.exec(readFileSync(join(root, "_headers"), "utf8"))[1].trim();
  const probe = readFileSync(fileURLToPath(new URL("probe.js", import.meta.url)));
  const asked = new Map();
  const waiting = [];
  const missing = [];
  let next = 1, now = null, hold = null, helloes = [];
  const give = () => {
    if (!hold || !waiting.length) return;
    const answer = hold; hold = null;
    answer.end(String(waiting.shift()));
  };
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, "http://localhost");
    const path = decodeURIComponent(url.pathname);
    const plain = (text, type = "text/plain") => response.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" }).end(text);
    if (path === "/__probe.js") return plain(probe, TYPES[".js"]);
    if (path === "/__hello") { now = url.searchParams.get("me"); hold?.end("bye"); hold = null; const at = url.searchParams.get("at"); helloes.forEach((one) => one(at)); helloes = []; return plain("ok"); }
    if (path === "/__next") {
      if (url.searchParams.get("me") !== now) return plain("bye");
      hold?.end(""); hold = response;
      response.writeHead(200, { "Content-Type": "text/plain", "Cache-Control": "no-store" });
      const patience = setTimeout(() => { if (hold === response) { hold = null; response.end(""); } }, 20000);
      response.on("close", () => { clearTimeout(patience); if (hold === response) hold = null; });
      return give();
    }
    const order = /^\/__order\/(\d+)\.js$/.exec(path);
    if (order) return plain(asked.get(Number(order[1]))?.code ?? "", TYPES[".js"]);
    const answer = /^\/__answer\/(\d+)$/.exec(path);
    if (answer) {
      let body = ""; for await (const part of request) body += part;
      const one = asked.get(Number(answer[1])); asked.delete(Number(answer[1]));
      plain("ok");
      if (one) { clearTimeout(one.timer); const { value, error } = JSON.parse(body); if (error) one.fail(new Error(error)); else one.done(value ?? undefined); }
      return;
    }
    try {
      const page = !extname(path) || path.endsWith(".html");
      let target = resolve(root, `.${extname(path) ? path : `${path.replace(/\/$/, "")}/index.html`}`);
      if (target !== root && !target.startsWith(root + sep)) throw new Error("path");
      let status = 200;
      const there = await access(target).then(() => true, () => false);
      if (/^\/404(?:\/|\/index\.html)?$/.test(path) || !there) { if (!page) throw new Error("missing"); target = join(root, "404", "index.html"); status = 404; }
      let body = await readFile(target);
      if (target.endsWith(".html")) body = body.toString("utf8").replace(/<head[^>]*>/, (head) => `${head}<script src="/__probe.js"></script>`);
      response.writeHead(status, { "Content-Type": TYPES[extname(target)] ?? "application/octet-stream", "Content-Security-Policy": policy, "Cache-Control": target.endsWith(".html") ? "no-store" : "max-age=600" }).end(body);
    } catch { missing.push(path); response.writeHead(404, { "Content-Type": "text/plain" }).end("Not found\n"); }
  });
  await new Promise((done) => server.listen(port, "127.0.0.1", done));
  /** Runs a function in the page that is open and answers what it answers. */
  const ask = (work, argument, patience = Number(process.env.ANSWER_MS ?? 60000)) => new Promise((done, fail) => {
    const id = next++;
    const told = argument === undefined ? "undefined" : JSON.stringify(argument);
    const code = `(async()=>{try{const value=await(${work})(${told});__answer(${id},{value:value===undefined?null:value})}catch(error){__answer(${id},{error:String(error)+"\\n"+(error&&error.stack||"")})}})();`;
    asked.set(id, { code, done, fail, timer: setTimeout(() => { asked.delete(id); const at = waiting.indexOf(id); if (at >= 0) waiting.splice(at, 1); fail(new Error(`the page did not answer in ${patience} ms: ${String(work).slice(0, 160)}`)); }, patience) });
    waiting.push(id); give();
  });
  /** The next page that says it is there. */
  const hello = (patience = 60000) => new Promise((done, fail) => { const timer = setTimeout(() => fail(new Error("no page came")), patience); helloes.push((at) => { clearTimeout(timer); done(at); }); });
  return { port: server.address().port, ask, hello, missing, close: async () => { now = null; hold?.end("bye"); hold = null; await new Promise((done) => setTimeout(done, 150)); server.closeAllConnections?.(); server.close(); } };
}
