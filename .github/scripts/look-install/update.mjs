// Throwaway: the released Ghost installed on GitHub's Windows, used by two people (one on the default look, one in Void), then
// updated to the new one the way the app's own updater does it (installer /P /R /UPDATE), and what each of them sees next.
//   node update.mjs <folder with the old bundles> <folder with the new ones> <out>
import { execFile, execFileSync, spawn } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
const [oldFolder, newFolder, out] = process.argv.slice(2);
const setupIn = (folder) => join(folder, readdirSync(folder, { recursive: true }).find((name) => name.endsWith("-setup.exe")));
const old = setupIn(oldFolder), next = setupIn(newFolder);
mkdirSync(out, { recursive: true });
const PORT = 9377;
const say = (...words) => { const line = words.join(" "); console.log(line); appendFileSync(join(out, "update.txt"), `${line}\n`); };
const shell = (code) => execFileSync("powershell", ["-NoProfile", "-Command", code], { encoding: "utf8" }).trim();
writeFileSync(join(out, "shot.ps1"), `param($File)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public class D { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); }'
[void][D]::SetProcessDPIAware()
$a = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$b = New-Object System.Drawing.Bitmap $a.Width, $a.Height; $g = [System.Drawing.Graphics]::FromImage($b)
$g.CopyFromScreen($a.Location, [System.Drawing.Point]::Empty, $a.Size); $b.Save($File)
`);
const screen = (name) => new Promise((done) => execFile("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(out, "shot.ps1"), join(out, `${name}.png`)], () => done()));
const folder = join(process.env.LOCALAPPDATA, "Ghost");
const exe = join(folder, "ghost.exe");
const running = () => shell("(Get-Process ghost -ErrorAction SilentlyContinue | ForEach-Object Id) -join ' '");
const quit = async () => { await sleep(1500); shell("Get-Process ghost -ErrorAction SilentlyContinue | Stop-Process -Force"); for (let i = 0; i < 40 && running(); i++) await sleep(250); await sleep(1500); };
const env = { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}` };
const open = (data) => { const child = spawn(exe, [], { env: data ? { ...env, GHOST_DATA_DIR: data } : env, detached: true, stdio: "ignore" }); child.unref(); };
async function attach(seconds = 40) {
  for (let i = 0; i < seconds * 2; i++) {
    const pages = await fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json()).catch(() => []);
    const one = pages.find((p) => p.type === "page" && /tauri|localhost/.test(p.url));
    if (one) {
      const socket = new WebSocket(one.webSocketDebuggerUrl);
      await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail; });
      let id = 0; const waiting = new Map(); const said = [];
      socket.onmessage = ({ data }) => { const m = JSON.parse(data); if (m.id) { waiting.get(m.id)?.(m); waiting.delete(m.id); } else if (m.method === "Runtime.exceptionThrown") said.push(m.params.exceptionDetails.exception?.description?.slice(0, 300) ?? m.params.exceptionDetails.text); else if (m.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(m.params.type)) said.push(m.params.args.map((a) => a.value ?? a.description ?? "").join(" ").slice(0, 300)); };
      const send = (method, params = {}) => new Promise((done) => { id += 1; waiting.set(id, done); socket.send(JSON.stringify({ id, method, params })); });
      await send("Runtime.enable");
      const evaluate = async (code) => { const { result } = await send("Runtime.evaluate", { expression: `(async () => { ${code} })()`, awaitPromise: true, returnByValue: true }); if (result?.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text); return result?.result?.value; };
      const picture = async (name) => { const { result } = await send("Page.captureScreenshot", { format: "png" }); if (result?.data) writeFileSync(join(out, `${name}.png`), Buffer.from(result.data, "base64")); };
      const key = async (code, name, modifiers = 0) => { for (const type of ["rawKeyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, windowsVirtualKeyCode: code, key: name, code: name, modifiers }); };
      return { evaluate, picture, key, said, close: () => socket.close() };
    }
    await sleep(500);
  }
  return null;
}
// What of a page can be pressed and begins with these words, in front of everything else.
const FIND = `const seen = (e) => e.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) && !e.disabled;
  const words = (e) => (e.getAttribute("aria-label") ?? e.textContent ?? "").replace(/\\s+/g, " ").trim();
  const find = (name) => [...document.querySelectorAll("button, a, [role=button], [role=tab], [role=radio], label, input[type=radio]")].filter(seen).find((e) => words(e).startsWith(name));`;
const press = async (page, name, wait = 1400) => {
  for (let i = 0; i < 24; i++) {
    if (await page.evaluate(`${FIND} const one = find(${JSON.stringify(name)}); if (!one) return false; one.click(); return true;`)) { say(`   pressed ${name}`); await sleep(wait); return true; }
    await sleep(250);
  }
  say(`   nothing called ${name}; there is: ${await page.evaluate(`${FIND} return [...document.querySelectorAll("button")].filter(seen).map(words).slice(0, 24).join(" | ");`)}`);
  return false;
};
const look = (page) => page.evaluate(`const d = document.documentElement; const s = getComputedStyle(d); return JSON.stringify({ ...d.dataset, window: s.getPropertyValue("--g-window").trim(), dialogs: [...document.querySelectorAll("dialog[open], [role=dialog]")].map((e) => (e.getAttribute("aria-label") ?? e.querySelector("h1, h2")?.textContent ?? "").trim()), heading: document.querySelector("h1")?.textContent?.trim() ?? null });`);
const saved = (data) => { for (const at of ["profiles/local/onboarding.json", "onboarding.json"]) { const file = join(data, at); if (existsSync(file)) return readFileSync(file, "utf8").replace(/\s+/g, " ").slice(0, 700); } return "no onboarding.json"; };

const own = join(process.env.LOCALAPPDATA, "dev.onghost.desktop"), other = join(process.env.RUNNER_TEMP ?? out, "void-data");
say("== the released Ghost goes in");
execFileSync(old, ["/S"]); await sleep(1500);
say(shell(`(Get-Item '${exe}').VersionInfo.FileVersion`));
for (const [who, data, theme] of [["default", null, null], ["void", other, "Void"]]) {
  open(data);
  const page = await attach();
  if (!page) { say(`${who}: no page to talk to; processes ${running()}`); await screen(`old-${who}-nothing`); continue; }
  await sleep(5000); await page.picture(`old-${who}-0-first`);
  await page.key(27, "Escape"); await sleep(1500);
  for (const step of ["Get started", "Continue", "Continue", "Open Ghost"]) await press(page, step, 2200);
  await sleep(1500); await page.key(27, "Escape"); await sleep(800);
  if (theme) {
    await page.key(188, ",", 2); await sleep(1800);
    await press(page, "Appearance", 1200); await press(page, theme, 1800); await page.picture(`old-${who}-1-chosen`);
    await page.key(27, "Escape"); await sleep(1200);
  }
  await page.picture(`old-${who}-2-at-work`); await screen(`old-${who}-3-screen`);
  say(`${who}, 0.29.2:`, await look(page)); if (page.said.length) say(`   its console: ${[...new Set(page.said)].join(" || ")}`);
  page.close(); await quit(); say(`   saved: ${saved(data ?? own)}`);
}
say("== the update, as the app does it: /P /R /UPDATE");
const began = Date.now();
const setup = spawn(next, ["/P", "/R", "/UPDATE"], { env, detached: true, stdio: "ignore" }); setup.unref();
let ended = null; setup.on("exit", (code) => { ended = code; say(`the installer ended with ${code} after ${((Date.now() - began) / 1000).toFixed(1)} s`); });
for (let i = 0; i < 6; i++) { await sleep(900); await screen(`update-${i}`); }
for (let i = 0; i < 160 && !(ended !== null && running()); i++) await sleep(500);
say(`Ghost runs again: ${running() || "no"} after ${((Date.now() - began) / 1000).toFixed(1)} s, version ${shell(`(Get-Item '${exe}').VersionInfo.FileVersion`)}`);
for (const at of [1, 2, 3, 4, 6]) { await sleep(at === 1 ? 500 : 1500); await screen(`after-${at}-screen`); }
let page = await attach(6);
if (!page) { say("its page is not reachable after the installer's own start; started once more by hand"); await quit(); open(null); page = await attach(); await sleep(5000); }
const walk = async (who) => {
  say(`${who}, after:`, await look(page)); await page.picture(`new-${who}-0-card`);
  say(`   the card: ${await page.evaluate(`return (document.querySelector("dialog[open]")?.innerText ?? "no card").replace(/\\s+/g, " ").slice(0, 900);`)}`);
};
await walk("default");
if (await press(page, "Put Gruvbox", 2600)) { await page.picture("new-default-1-put-back"); say("   ", await look(page)); await press(page, "Use the new look", 2600); await page.picture("new-default-2-new-again"); say("   ", await look(page)); }
if (await press(page, "Take the new tour", 3500)) { await page.picture("new-default-3-tour"); await page.key(27, "Escape"); await sleep(1500); }
await page.picture("new-default-4-at-work"); await screen("new-default-5-screen");
if (page.said.length) say(`   its console: ${[...new Set(page.said)].join(" || ")}`);
page.close(); await quit(); say(`   saved: ${saved(own)}`);
open(other); page = await attach(); await sleep(6000); await screen("new-void-screen"); await walk("void");
if (await press(page, "Use the new look", 2600)) { await page.picture("new-void-1-new-look"); say("   ", await look(page)); await press(page, "Put Void back", 2600); await page.picture("new-void-2-void-again"); say("   ", await look(page)); }
await page.key(27, "Escape"); await sleep(1500); await page.picture("new-void-3-at-work"); await screen("new-void-4-screen");
if (page.said.length) say(`   its console: ${[...new Set(page.said)].join(" || ")}`);
page.close(); await quit(); say(`   saved: ${saved(other)}`);
open(own); page = await attach(); await sleep(5000); say("default, once more:", await look(page)); await page.picture("new-default-6-next-start"); page.close(); await quit();
for (const [name, data] of [["own", own], ["void", other]]) for (const at of ["logs", "profiles/local/logs"]) { const from = join(data, at); if (existsSync(from)) for (const file of readdirSync(from).filter((f) => /\.log/.test(f))) cpSync(join(from, file), join(out, `${name}-${at.replaceAll("/", "-")}-${file}.txt`)); }
process.exit(0);
