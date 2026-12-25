// The remote page (the app on a phone) in an iPhone simulator's own Safari: every state, light and dark, with the keyboard up and
// its sheets open, a picture of each. Served by the website's development server, whose fixture knows no computer.
//   node phone.mjs <udid> <axe> <out> <port>
import { execFile } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
const [udid, axe, out, port] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const run = (file, args, seconds = 60) => new Promise((done, fail) => execFile(file, args, { timeout: seconds * 1000, killSignal: "SIGKILL", maxBuffer: 1 << 26 }, (error, said, err) => (error ? fail(new Error(`${args.slice(0, 3).join(" ")}: ${String(err || error.message).slice(0, 200)}`)) : done(said))));
const began = Date.now();
const say = (text) => { const line = `${String(Math.round((Date.now() - began) / 1000)).padStart(4)} s  ${text}`; console.log(line); appendFileSync(`${out}/report.txt`, `${line}\n`); };
let count = 0;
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
await open("", 45000); await shot("list-first"); await open("", 6000);
for (const appearance of ["light", "dark"]) for (const view of ["", "&view=empty", "&view=away", "&view=unpaired", "&view=ended", "&view=pair", "&view=chat", "&view=chat-idle", "&view=chat-empty", "&view=chat-factory", "&view=chat-questions", "&view=chat-asking", "&view=chat-live", "&view=chat-images", "&view=chat-error"]) {
  if (appearance === "dark" && /ended|pair$|empty$|error/.test(view)) continue;
  await open(`${view}&theme=aura&appearance=${appearance}`); await shot(`${appearance}-${view.replace("&view=", "") || "list"}`);
}
for (const theme of ["void", "claude", "bone"]) { await open(`&view=chat-idle&theme=${theme}&appearance=light`); await shot(`${theme}-chat-light`); }
// The message box with the keyboard over the page's foot, and words in it.
await open("&view=chat-idle&theme=aura&appearance=light", 4000);
if (await tap(["TextArea", "Message", "Ask"], 2500)) { await shot("keyboard"); await run(axe, ["type", "Look at the settings page once more and say what still moves when it opens, please", "--udid", udid], 90).catch((e) => say(e.message)); await sleep(1500); await shot("keyboard-words"); await swipe(300, 520, 1500); await shot("keyboard-scrolled"); }
await open("&view=chat-idle&theme=aura&appearance=dark", 4000);
if (await tap(["TextArea", "Message", "Ask"], 2500)) await shot("keyboard-dark");
// A long chat read upwards, and the bar small.
await open("&view=chat-factory&theme=aura&appearance=light", 4000); await swipe(300, 650); await shot("chat-up"); await swipe(650, 250); await swipe(650, 250); await shot("chat-down");
// Its sheets: a new chat, the model, the attachments.
await open("&theme=aura&appearance=light", 4000); if (await tap(["New chat"], 1800)) await shot("sheet-new-chat");
await open("&view=chat-idle&theme=aura&appearance=light", 4000);
for (const [name, words] of [["sheet-model", ["Model", "Choose a model", "Opus", "Sonnet", "Default"]], ["sheet-add", ["Add", "Attach"]], ["sheet-account", ["Account"]]]) if (await tap(words, 1800)) { await shot(name); await open("&view=chat-idle&theme=aura&appearance=light", 3000); }
await open("&theme=aura&appearance=light", 3500); await swipe(600, 200); await shot("list-scrolled");
say(`${count} pictures`);
