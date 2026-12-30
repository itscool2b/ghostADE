import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export async function notify(address, send = fetch) {
  const url = new URL(address);
  if (url.protocol !== "https:" || url.username || url.password)
    throw new Error("Use an HTTPS webhook address.");
  const response = await send(url, {
    method: "POST",
    redirect: "error",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ event: "chat_finished" }),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error("The webhook returned an error.");
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const address = await readFile(join(process.env.GHOST_EXTENSION_DATA, "webhook.txt"), "utf8");
    await notify(address.trim());
  } catch {
    console.error("Check webhook.txt in this extension's private data folder.");
    process.exitCode = 1;
  }
}
