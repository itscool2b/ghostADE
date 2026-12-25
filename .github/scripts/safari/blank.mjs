// Does Safari draw at all here, and which camera sees it? A plain page and the website, photographed three ways.
//   node blank.mjs <site> <out> <tools>
import { execFile } from "node:child_process";
import { cpSync, writeFileSync } from "node:fs";
import { driver } from "./driver.mjs";
import { serve } from "./serve.mjs";
const [site, out, tools] = process.argv.slice(2);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const run = (file, args) => new Promise((done) => execFile(file, args, { timeout: 30_000, killSignal: "SIGKILL" }, (error, a, b) => done(error ? `failed: ${String(b || error.message).trim().slice(0, 300)}` : String(a).trim())));
const folder = `${out}/../with-plain`; cpSync(site, folder, { recursive: true });
writeFileSync(`${folder}/plain.html`, `<!doctype html><html lang="en"><head><title>Plain</title></head><body style="margin:40px;font:28px sans-serif"><h1>A plain page</h1><div style="width:300px;height:160px;background:#8cc3ff"></div></body></html>`);
const server = await serve(folder); const url = (path) => `http://127.0.0.1:${server.port}${path}`;
const say = (...words) => console.log(new Date().toISOString().slice(11, 19), ...words);
const PAGES = [["plain", "/plain.html"], ["home", "/"], ["terms", "/terms"]];
let pid = 0;
for (const [name, path] of PAGES) {
  const came = server.hello().catch((error) => error.message);
  await run("open", ["-a", "Safari", url(path)]); say(name, await came);
  pid ||= Number((await run("pgrep", ["-x", "Safari"])).split("\n")[0]);
  await sleep(4000); await run(`${tools}/press`, [String(pid), "front"]); await sleep(1500);
  say("asked", JSON.stringify(await server.ask("() => ({ seen: document.visibilityState, focus: document.hasFocus(), still: matchMedia('(prefers-reduced-motion: reduce)').matches, size: [innerWidth, innerHeight], thread: Boolean(document.querySelector('[data-thread]')), ground: getComputedStyle(document.body).backgroundColor, first: document.elementFromPoint(innerWidth / 2, innerHeight / 3)?.outerHTML.slice(0, 160) })", undefined, 15_000).catch((error) => error.message)));
  const [number] = (await run(`${tools}/press`, [String(pid), "window"])).split(" ");
  say(await run("screencapture", ["-x", "-o", "-l", number, `${out}/window-${name}.png`]) || "window", await run("screencapture", ["-x", `${out}/screen-${name}.png`]) || "screen");
}
writeFileSync(`${out}/log.txt`, await new Promise((done) => execFile("log", ["show", "--last", "4m", "--style", "compact", "--predicate", "process BEGINSWITH 'com.apple.WebKit' OR process == 'Safari'"], { maxBuffer: 1 << 28, timeout: 90_000 }, (_, text) => done(String(text).split("\n").filter((line) => /error|fault|fail|crash|GPU|IOSurface|Metal|suspend|occlu|hidden/i.test(line)).slice(-900).join("\n")))));
writeFileSync(`${out}/processes.txt`, await run("bash", ["-c", "ps aux | grep -i -E 'webkit|safari' | cut -c1-200; ls -t ~/Library/Logs/DiagnosticReports /Library/Logs/DiagnosticReports | head -30"]));
await run("killall", ["Safari"]); await sleep(1500);
try {
  const safari = await driver(); say(JSON.stringify(safari.capabilities)); await safari.size(1440, 900);
  for (const [name, path] of PAGES) {
    await safari.goto(url(path)); await sleep(3500); await safari.shot(`${out}/driver-${name}.png`);
    say(name, JSON.stringify(await safari.run("return { seen: document.visibilityState, focus: document.hasFocus(), still: matchMedia('(prefers-reduced-motion: reduce)').matches, size: [innerWidth, innerHeight], thread: Boolean(document.querySelector('[data-thread]')) }")));
    await run("screencapture", ["-x", `${out}/driver-screen-${name}.png`]);
  }
  await safari.close();
} catch (error) { say("the driver:", error.message); }
await server.close(); process.exit(0);
