import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export function lastAnswer(read) {
  // The command returns the latest turn in its human-readable format. Fail closed
  // on an incomplete answer or a new format.
  const match = /^Agent: ([\s\S]*?)\r?\nThe turn finished\.\r?$/m.exec(read);
  if (!match?.[1] || /^Agent: /m.test(match[1]))
    throw new Error("No single completed answer in this turn.");
  return match[1];
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { GHOST_EXTENSION_CHAT: chat, GHOST_COMMAND: command } = process.env;
  if (!chat || !command)
    throw new Error("Run this command in a chat and allow it to read that project.");
  const result = execFileSync(command, ["read", chat, "--turns", "1", "--json"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    timeout: 25000,
  });
  process.stdout.write(lastAnswer(JSON.parse(result).text));
}
