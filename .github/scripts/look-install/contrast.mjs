// Throwaway: Ghost installed on GitHub's Windows and walked by keys while Windows' own high contrast is on.
//   node contrast.mjs <folder with the bundle> <out>
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
const [made, out] = process.argv.slice(2);
const kit = dirname(fileURLToPath(import.meta.url));
mkdirSync(out, { recursive: true });
const say = (...words) => { const line = words.join(" "); console.log(line); appendFileSync(join(out, "contrast.txt"), `${line}\n`); };
const shell = (code) => execFileSync("powershell", ["-NoProfile", "-Command", code], { encoding: "utf8" }).trim();
const run = (script, ...args) => { const ran = spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(kit, script), ...args], { encoding: "utf8", timeout: 90000 }); return `${ran.stdout ?? ""}${ran.stderr ?? ""}`.trim(); };
const keys = (text) => shell(`Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('${text}')`);
let n = 0;
const shot = async (name, wait = 900) => { await sleep(wait); n += 1; run("contrast.ps1", "-Do", "shot", "-File", join(out, `${String(n).padStart(2, "0")}-${name}.png`)); };
const press = async (name, wait = 1200) => { say("press:", run("uia.ps1", "-Do", "press", "-Name", name, "-Wait", "12").slice(0, 160)); await sleep(wait); };
say(run("turn-film.ps1", "-Do", "prepare"));
const setup = join(made, readdirSync(made, { recursive: true }).find((name) => name.endsWith("-setup.exe")));
execFileSync(setup, ["/S"]); await sleep(1500); say("installed");
const exe = join(process.env.LOCALAPPDATA, "Ghost", "ghost.exe"), data = join(process.env.LOCALAPPDATA, "dev.onghost.desktop");
const quit = async () => { shell("Get-Process ghost -ErrorAction SilentlyContinue | Stop-Process -Force; exit 0"); await sleep(1500); };
const open = async (wait) => { spawn(exe, [], { detached: true, stdio: "ignore" }).unref(); await sleep(wait); say(run("contrast.ps1", "-Do", "front")); };
await quit();
for (const theme of ["hcblack", "hcwhite"]) {
  say(`== ${theme}`); say(run("contrast.ps1", "-Do", "on", "-Theme", theme));
  if (theme === "hcblack") {
    await open(14000); await shot(`${theme}-setup`); keys("{TAB}{TAB}"); await shot(`${theme}-setup-tab`);
    await press("Get started", 2500); await shot(`${theme}-setup-agents`);
    await quit();
    const file = join(data, readdirSync(data, { recursive: true }).find((one) => /(^|[\\/])onboarding\.json$/.test(one)));
    const all = JSON.parse(readFileSync(file, "utf8")); all.boot_seen = true; all.preferences.completed = true; all.preferences.step = "project"; writeFileSync(file, JSON.stringify(all));
  }
  await open(12000); await shot(`${theme}-start`); keys("{ESC}"); await shot(`${theme}-window`);
  for (let i = 0; i < 6; i++) { keys("{TAB}"); if (i % 2) await shot(`${theme}-tab-${i + 1}`, 300); }
  keys("^k"); await shot(`${theme}-search`, 1500); keys("{DOWN}{DOWN}"); await shot(`${theme}-search-down`, 500); keys("{ESC}"); await sleep(600);
  keys("^n"); await shot(`${theme}-new-chat`, 2200); keys("Words in the message box"); await shot(`${theme}-new-chat-typed`, 500);
  for (let i = 0; i < 4; i++) { keys("{TAB}"); await shot(`${theme}-new-chat-tab-${i + 1}`, 300); }
  keys("{ENTER}"); await shot(`${theme}-new-chat-menu`, 1200); keys("{ESC}"); await sleep(500);
  keys("^,"); await shot(`${theme}-settings`, 2600);
  for (let i = 0; i < 5; i++) { keys("{TAB}"); if (i > 1) await shot(`${theme}-settings-tab-${i + 1}`, 300); }
  for (const page of ["Appearance", "Agents", "Browser", "Voice", "Remote access"]) { await press(page, 1800); await shot(`${theme}-settings-${page.toLowerCase().replace(" ", "-")}`, 300); }
  keys("{ESC}"); await shot(`${theme}-back`, 1200);
  await quit();
}
// The scheme comes and goes under an open window, in a look of the person's own: Dark under a white one, Light under a black one.
say(run("contrast.ps1", "-Do", "off"));
for (const [look, theme] of [["dark", "hcwhite"], ["light", "hcblack"]]) {
  say(`== ${look}, then ${theme} while it runs`);
  const file = join(data, readdirSync(data, { recursive: true }).find((one) => /(^|[\\/])onboarding\.json$/.test(one)));
  const all = JSON.parse(readFileSync(file, "utf8")); all.preferences.appearance = look; writeFileSync(file, JSON.stringify(all));
  await open(12000); keys("{ESC}"); await shot(`live-${look}`);
  say(run("contrast.ps1", "-Do", "on", "-Theme", theme)); await shot(`live-${look}-${theme}-behind`, 500);
  say(run("contrast.ps1", "-Do", "front")); await shot(`live-${look}-${theme}`);
  n += 1; run("contrast.ps1", "-Do", "size", "-File", join(out, `${n}-live-${look}-${theme}-growing.png`)); await shot(`live-${look}-${theme}-grown`);
  say(run("contrast.ps1", "-Do", "off")); say(run("contrast.ps1", "-Do", "front")); await shot(`live-${look}-after`);
  await quit();
}
process.exit(0);
