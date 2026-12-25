// Throwaway: the released Ghost installed on GitHub's Windows, used by two people (one on the default look, one in Void), then
// updated to the new one the way the app's own updater does it (installer /P /R /UPDATE), and what each of them sees next.
// A release build answers no DevTools, so it is watched by pictures of the screen and pressed by UI Automation (uia.ps1).
//   node update.mjs <folder with the old bundles> <folder with the new ones> <out>
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
const [oldFolder, newFolder, out] = process.argv.slice(2);
const kit = dirname(fileURLToPath(import.meta.url));
const setupIn = (folder) => join(folder, readdirSync(folder, { recursive: true }).find((name) => name.endsWith("-setup.exe")));
const old = setupIn(oldFolder), next = setupIn(newFolder);
mkdirSync(out, { recursive: true });
const say = (...words) => { const line = words.join(" "); console.log(line); appendFileSync(join(out, "update.txt"), line + "\n"); };
const shell = (code) => execFileSync("powershell", ["-NoProfile", "-Command", code], { encoding: "utf8" }).trim();
writeFileSync(join(out, "shot.ps1"), [
  "param($File)",
  "Add-Type -AssemblyName System.Windows.Forms, System.Drawing",
  "Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public class D { [DllImport(\"user32.dll\")] public static extern bool SetProcessDPIAware(); }'",
  "[void][D]::SetProcessDPIAware()",
  "$a = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds",
  "$b = New-Object System.Drawing.Bitmap $a.Width, $a.Height; $g = [System.Drawing.Graphics]::FromImage($b)",
  "$g.CopyFromScreen($a.Location, [System.Drawing.Point]::Empty, $a.Size); $b.Save($File)",
].join("\r\n"));
let count = 0;
const screen = (name) => { count += 1; const file = join(out, String(count).padStart(2, "0") + "-" + name + ".png"); return new Promise((done) => execFile("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(out, "shot.ps1"), file], () => done())); };
const uia = (what, name = "", wait = 20) => { const ran = spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(kit, "uia.ps1"), "-Do", what, ...(name ? ["-Name", name] : []), "-Wait", String(wait)], { encoding: "utf8", timeout: (wait + 40) * 1000 }); const said = ((ran.stdout ?? "") + (ran.stderr ?? "")).replace(/\s+/g, " ").trim(); say("   " + what + ":", said.slice(0, 1500)); return ran.status === 0; };
const keys = (text) => shell("Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('" + text + "')");
const folder = join(process.env.LOCALAPPDATA, "Ghost"), exe = join(folder, "ghost.exe");
const running = () => shell("(Get-Process ghost -ErrorAction SilentlyContinue | ForEach-Object Id) -join ' '");
const quit = async () => { await sleep(1500); shell("Get-Process ghost -ErrorAction SilentlyContinue | ForEach-Object { [void]$_.CloseMainWindow() }"); for (let i = 0; i < 24 && running(); i++) await sleep(250); if (running()) { shell("Get-Process ghost -ErrorAction SilentlyContinue | Stop-Process -Force"); for (let i = 0; i < 40 && running(); i++) await sleep(250); } await sleep(1500); };
const open = (data) => { const child = spawn(exe, [], { env: data ? { ...process.env, GHOST_DATA_DIR: data } : process.env, detached: true, stdio: "ignore" }); child.unref(); };
const fileOf = (data) => { if (!existsSync(data)) return null; const name = readdirSync(data, { recursive: true }).find((one) => /(^|[\\/])onboarding\.json$/.test(one)); return name ? join(data, name) : null; };
const saved = (data) => { const file = fileOf(data); return file ? readFileSync(file, "utf8").replace(/\s+/g, " ").slice(0, 700) : "no onboarding.json in " + data; };
/** Setup counted as done, in the theme named, if any. */
const through = (data, theme) => { const file = fileOf(data); if (!file) return say("   nothing saved to change in", data); const all = JSON.parse(readFileSync(file, "utf8")); all.boot_seen = true; all.preferences.completed = true; all.preferences.step = "project"; if (theme) all.preferences.theme = theme; writeFileSync(file, JSON.stringify(all)); };
const own = join(process.env.LOCALAPPDATA, "dev.onghost.desktop"), other = join(process.env.RUNNER_TEMP ?? out, "void-data");
const version = () => shell("(Get-Item '" + exe + "').VersionInfo.FileVersion");

say("== the released Ghost goes in");
execFileSync(old, ["/S"]); await sleep(1500); say(version());
for (const [who, data, theme] of [["default", null, null], ["void", other, "void"]]) {
  open(data); await sleep(14000); await screen("old-" + who + "-first"); await quit(); say(who + ", at first:", saved(data ?? own));
  through(data ?? own, theme);
  open(data); await sleep(12000); await screen("old-" + who + "-at-work"); await quit(); say(who + ", at work:", saved(data ?? own));
}
say("== the update, as the app does it: /P /R /UPDATE");
const began = Date.now(); let ended = null;
const setup = spawn(next, ["/P", "/R", "/UPDATE"], { detached: true, stdio: "ignore" }); setup.unref();
setup.on("exit", (code) => { ended = code; say("the installer ended with " + code + " after " + ((Date.now() - began) / 1000).toFixed(1) + " s"); });
for (let i = 0; i < 5; i++) { await sleep(900); await screen("update"); }
for (let i = 0; i < 160 && !(ended !== null && running()); i++) await sleep(500);
say("Ghost runs again: " + (running() || "no") + " after " + ((Date.now() - began) / 1000).toFixed(1) + " s, version " + version());
for (let i = 0; i < 4; i++) { await sleep(i ? 1600 : 400); await screen("after"); }
await sleep(3000);
say("default, after:"); uia("words", "", 40); uia("buttons"); await screen("new-default-card");
if (uia("press", "Put Gruvbox")) { await sleep(2600); await screen("new-default-put-back"); uia("words"); }
if (uia("press", "Use the new look")) { await sleep(2600); await screen("new-default-new-again"); uia("words"); }
if (uia("press", "Take the new tour")) { await sleep(3600); await screen("new-default-tour"); uia("words"); keys("{ESC}"); await sleep(1500); }
await screen("new-default-at-work"); await quit(); say("   saved:", saved(own));
say("void, after:"); open(other); await sleep(13000); await screen("new-void-card"); uia("words", "", 40); uia("buttons");
if (uia("press", "Use the new look")) { await sleep(2600); await screen("new-void-new-look"); uia("words"); }
if (uia("press", "Put Void back")) { await sleep(2600); await screen("new-void-void-again"); uia("words"); }
keys("{ESC}"); await sleep(1800); await screen("new-void-at-work"); await quit(); say("   saved:", saved(other));
say("default, once more:"); open(null); await sleep(12000); await screen("new-default-next-start"); uia("buttons"); await quit(); say("   saved:", saved(own));
for (const [name, data] of [["own", own], ["void", other]]) if (existsSync(data)) for (const file of readdirSync(data, { recursive: true }).filter((f) => /[\\/]logs[\\/][^\\/]+\.log/.test(f))) cpSync(join(data, file), join(out, name + "-" + file.replace(/[\\/]/g, "-") + ".txt"));
process.exit(0);
