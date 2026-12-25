// The remote page (the app on a phone) in an iPhone simulator's own Safari: every state, light and dark, with the keyboard up and
// its sheets open, a picture of each. Served by the website's development server, whose fixture knows no computer.
//   node phone.mjs <udid> <axe> <out> <port>
import { execFile } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
const [udid, axe, out, port] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const run = (file, args, seconds = 60) => new Promise((done, fail) => execFile(file, args, { timeout: seconds * 1000, killSignal: "SIGKILL", maxBuffer: 1 << 26 }, (error, said, err) => (error ? fail(new Error(`${args.slice(0, 3).join(" ")}: ${String(err || error.message).slice(0, 200)}`)) : done(said))));
const began = Date.now();
const say = (text) => { const line = `${String(Math.round((Date.now() - began) / 1000)).padStart(4)} s  ${text}`; console.log(line); appendFileSync(`${out}/report.txt`, `${line}\n`); };
let count = 0;
/** The parts wanted, all of them without PARTS: looks, states, asks, probe, sheets. */
const wants = (part) => !process.env.PARTS || process.env.PARTS.split(",").includes(part);
// What the probe on the page heard, a line each, with this computer's clock.
createServer((asked, answer) => { appendFileSync(`${out}/probe.txt`, `${((Date.now() - began) / 1000).toFixed(2)}  ${decodeURIComponent(asked.url.slice(2))}\n`); answer.setHeader("access-control-allow-origin", "*"); answer.end(); }).listen(1494, "127.0.0.1").unref();
const shot = async (name) => { count += 1; await run("xcrun", ["simctl", "io", udid, "screenshot", "--type=png", `${out}/${String(count).padStart(2, "0")}-${name}.png`]).catch((e) => say(e.message)); };
const open = async (query, wait = 3500) => { await run("xcrun", ["simctl", "openurl", udid, `http://127.0.0.1:${port}/remote?fixture${query}`]).catch((e) => say(e.message)); await sleep(wait); };
/** What the screen holds, by its accessibility tree. */
const parts = async () => {
  for (let i = 0; i < 4; i += 1) try {
    const all = []; const walk = (one) => { if (Array.isArray(one)) return one.forEach(walk); if (one?.frame) all.push({ label: one.AXLabel ?? one.title ?? "", value: one.AXValue ?? "", role: one.type ?? one.role ?? "", ...one.frame }); (one?.children ?? []).forEach(walk); };
    walk(JSON.parse(await run(axe, ["describe-ui", "--udid", udid], 60))); return all;
  } catch (error) { say(`describe-ui: ${error.message}`); await sleep(3000); }
  return [];
};
const tap = async (names, wait = 1500) => {
  const all = await parts();
  for (const name of names) {
    const one = all.find((p) => p.width > 4 && (p.label.startsWith(name) || (name === "TextArea" && /TextArea|TextView|TextField/i.test(p.role) && !/ddress/.test(p.label))));
    if (!one) continue;
    await run(axe, ["tap", "-x", String(Math.round(one.x + one.width / 2)), "-y", String(Math.round(one.y + one.height / 2)), "--udid", udid]).catch((e) => say(e.message));
    say(`tapped ${name} (${one.role} "${one.label.slice(0, 40)}") at ${Math.round(one.x + one.width / 2)}, ${Math.round(one.y + one.height / 2)}`); await sleep(wait); return one;
  }
  say(`nothing called ${names.join(" or ")}; there is: ${all.filter((p) => p.label).map((p) => `${p.role}:${p.label.slice(0, 26)}`).slice(0, 40).join(" | ")}`); return null;
};
const swipe = async (from, to, wait = 1200) => { await run(axe, ["swipe", "--start-x", "190", "--start-y", String(from), "--end-x", "190", "--end-y", String(to), "--udid", udid]).catch((e) => say(e.message)); await sleep(wait); };
/** The screen in points, from a picture's own size: the buttons stand at known places from its edges. */
const size = async () => { const file = `${out}/size.png`; await run("xcrun", ["simctl", "io", udid, "screenshot", "--type=png", file]); const { readFileSync, unlinkSync } = await import("node:fs"); const png = readFileSync(file); unlinkSync(file); return { width: png.readUInt32BE(16) / 3, height: png.readUInt32BE(20) / 3 }; };
await open("", 45000); await shot("list-first"); await open("", 6000);
const { width, height } = await size(); const top = height > 850 && width > 395 ? 62 : 47; say(`the screen is ${width} by ${height}, its bar ${top}`);
const at = async (name, x, y, wait = 1600) => { await run(axe, ["tap", "-x", String(Math.round(x)), "-y", String(Math.round(y)), "--udid", udid]).catch((e) => say(`${name}: ${e.message}`)); say(`tapped ${name} at ${Math.round(x)}, ${Math.round(y)}`); await sleep(wait); };
const places = { newChat: [width / 2, height - 136], box: [120, height - 180], picture: [40, height - 136], model: [width - 26, top + 30], more: [width - 74, top + 30], menu: [width - 26, top + 30] };
// What the bars show: the page's ground to both edges, in every look.
if (wants("looks")) for (const [theme, appearance] of [["aura", "light"], ["aura", "dark"], ["bone", "light"], ["bone", "dark"], ["void", "dark"], ["claude", "dark"], ["gruvbox", "light"]]) for (const view of ["", "&view=chat-idle"]) { await open(`${view}&theme=${theme}&appearance=${appearance}`); await shot(`${theme}-${appearance}-${view ? "chat" : "list"}`); }
if (wants("states")) for (const view of ["&view=chat-asking", "&view=chat-questions", "&view=unpaired", "&view=chat-factory"]) { await open(`${view}&theme=aura&appearance=dark`); await shot(`dark${view.replace("&view=", "-")}`); }
// What a request shows: its whole command folded, opened by a tap and read to its end, an edit, and one line.
if (wants("asks")) for (const appearance of ["light", "dark"]) for (const ask of ["script", "edit", "terminal"]) {
  await open(`&view=chat-asking&ask=${ask}&theme=aura&appearance=${appearance}`); await shot(`${appearance}-asks-${ask}`);
  if (ask === "script") { await at("Show all", 83, height - 328); await shot(`${appearance}-asks-script-open`); await swipe(560, 230); await shot(`${appearance}-asks-script-end`); }
}
// What the page hears while the keyboard goes: a board of its own events (only in this tree).
if (wants("probe")) {
  say("the probe"); await open("&view=chat-idle&probe&theme=aura&appearance=light"); await at("the message box", ...places.box, 3000); await shot("probe-keyboard");
say("types"); await run(axe, ["type", "Look at the settings page", "--udid", udid], 90).catch((e) => say(e.message)); await sleep(1500); await shot("probe-typed"); await sleep(4000); await shot("probe-typed-later"); say("swipes"); await swipe(300, 380); await shot("probe-swiped"); say("the probe ends");
}
// The sheets, from their buttons, and the keyboard.
if (wants("sheets")) for (const appearance of ["light", "dark"]) {
  const look = `&theme=aura&appearance=${appearance}`;
  await open(look); await at("New chat", ...places.newChat, 300); await shot(`${appearance}-new-chat-rising`); await sleep(1400); await shot(`${appearance}-new-chat`);
  await open(look); await at("the list's menu", ...places.menu); await shot(`${appearance}-list-menu`);
  await open(`&view=chat-idle${look}`); await at("Model and agent", ...places.model); await shot(`${appearance}-model`); await at("beside the sheet", width / 2, top + 60); await shot(`${appearance}-model-closed`);
  await at("the chat's menu", ...places.more); await shot(`${appearance}-chat-menu`);
  await open(`&view=chat-idle${look}`); await at("the message box", ...places.box, 3000); await shot(`${appearance}-keyboard`);
  await run(axe, ["type", "Look at the settings page once more and say what still moves when it opens, please", "--udid", udid], 90).catch((e) => say(e.message)); await sleep(1500); await shot(`${appearance}-keyboard-words`);
  await swipe(200, 330, 1500); await shot(`${appearance}-keyboard-scrolled`);
  await open(`&view=chat-factory${look}`); await swipe(300, 600); await shot(`${appearance}-chat-up`); await swipe(600, 250); await swipe(600, 250); await shot(`${appearance}-chat-down`);
}
if (wants("looks")) { await open("&theme=aura&appearance=dark", 3500); await swipe(600, 200); await shot("dark-list-scrolled"); }
say(`${count} pictures`);
