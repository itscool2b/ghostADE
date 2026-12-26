// Safari through its own driver: it goes to a page, photographs what WebKit has drawn, runs a script and presses.
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
export async function driver(port = 4455) {
  const own = spawn("safaridriver", ["-p", String(port)], { stdio: "inherit" });
  const call = async (method, path, body) => {
    const answer = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
    const { value } = await answer.json();
    if (value?.error) throw new Error(`${value.error}: ${value.message}`);
    return value;
  };
  for (let i = 0; ; i += 1) try { await call("GET", "/status"); break; } catch (error) { if (i > 40) throw error; await sleep(250); }
  const { sessionId, capabilities } = await call("POST", "/session", { capabilities: { alwaysMatch: { browserName: "safari" } } });
  const at = `/session/${sessionId}`;
  return {
    capabilities,
    goto: (url) => call("POST", `${at}/url`, { url }),
    run: (script, ...args) => call("POST", `${at}/execute/sync`, { script, args }),
    size: (width, height) => call("POST", `${at}/window/rect`, { x: 0, y: 30, width, height }),
    async shot(file) { writeFileSync(file, Buffer.from(await call("GET", `${at}/screenshot`), "base64")); },
    async close() { await call("DELETE", at).catch(() => {}); own.kill(); },
  };
}
