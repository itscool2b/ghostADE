// Throwaway: Windows itself turns light and dark under an open Ghost, and a person chooses while it is light: what stands behind
// the page meanwhile, frame by frame.   node turn.mjs <folder with the bundle> <out>
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
const [made, out] = process.argv.slice(2);
const kit = dirname(fileURLToPath(import.meta.url));
mkdirSync(out, { recursive: true });
const say = (...words) => { const line = words.join(" "); console.log(line); appendFileSync(join(out, "turn.txt"), `${line}\n`); };
const shell = (code) => execFileSync("powershell", ["-NoProfile", "-Command", code], { encoding: "utf8" }).trim();
const film = (...args) => { const ran = spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(kit, "turn-film.ps1"), ...args], { encoding: "utf8", timeout: 120000, maxBuffer: 1 << 26 }); return `${ran.stdout ?? ""}${ran.stderr ?? ""}`.trim(); };
const keys = (text) => shell(`Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('${text}')`);
say(film("-Do", "prepare")); await sleep(3000);
spawn("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(kit, "turn-film.ps1"), "-Do", "backdrop", "-Ms", "1500000"], { detached: true, stdio: "ignore" }).unref();
const setup = join(made, readdirSync(made, { recursive: true }).find((name) => name.endsWith("-setup.exe")));
execFileSync(setup, ["/S"]); await sleep(1500); say("installed");
const exe = join(process.env.LOCALAPPDATA, "Ghost", "ghost.exe"), data = join(process.env.LOCALAPPDATA, "dev.onghost.desktop");
const quit = async () => { shell("Get-Process ghost -ErrorAction SilentlyContinue | Stop-Process -Force; exit 0"); await sleep(1500); };
const open = async (wait) => { spawn(exe, [], { detached: true, stdio: "ignore" }).unref(); await sleep(wait); };
await quit(); await open(14000);
let n = 0;
const look = async (name, ...args) => { n += 1; const folder = join(out, `${String(n).padStart(2, "0")}-${name}`); say(`== ${name}`); say(film("-Do", "film", "-Out", folder, ...args)); await sleep(1200); };
// Setup, over the window's own ground: the caption, the left side, the foot, the middle.
await look("setup-system-light", "-System", "light"); await look("setup-system-dark", "-System", "dark");
await quit();
const file = join(data, readdirSync(data, { recursive: true }).find((one) => /(^|[\\/])onboarding\.json$/.test(one)));
const all = JSON.parse(readFileSync(file, "utf8")); all.boot_seen = true; all.preferences.completed = true; all.preferences.step = "project"; writeFileSync(file, JSON.stringify(all));
say("look:", all.preferences.appearance, all.preferences.theme);
await open(12000); keys("{ESC}"); await sleep(1500);
for (const to of ["light", "dark", "light", "dark", "light"]) await look(`system-${to}`, "-System", to);
// By hand, in a light system: Dark, then System, which is light and which only the window can say.
keys("^,"); await sleep(2500);
say(film("-Do", "film", "-Out", join(out, "00-to-appearance"), "-Press", "Appearance", "-Ms", "1800")); await sleep(1500);
for (const [name, press] of [["hand-dark", "Dark"], ["hand-system-that-is-light", "System"], ["hand-dark-again", "Dark"], ["hand-light", "Light"]]) await look(name, "-Press", press, "-Ms", "3400", "-Width", "1440");
await look("system-dark-while-light-is-chosen", "-System", "dark"); await look("hand-system-that-is-dark", "-Press", "System", "-Ms", "3400", "-Width", "1440");
for (const log of existsSync(data) ? readdirSync(data, { recursive: true }).filter((f) => /[\\/]logs[\\/][^\\/]+\.log/.test(f)) : []) writeFileSync(join(out, `${log.replace(/[\\/]/g, "-")}.txt`), readFileSync(join(data, log)));
await quit(); process.exit(0);
