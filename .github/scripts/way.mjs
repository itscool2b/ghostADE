import { readFileSync, writeFileSync } from "node:fs";
const path = "apps/ios/Ghost/Chat/ChatList.swift";
const holds = "        position.isPositionedByUser = true\n";
const ways = { user: holds, both: "        position.scrollTo(y: window.top)\n" + holds, y: "        position.scrollTo(y: window.top)\n", fresh: "        position = ScrollPosition()\n" };
const text = readFileSync(path, "utf8");
if (process.argv[2] === "as-is") process.exit(0);
if (text.split(holds).length !== 2) throw new Error("not there once");
writeFileSync(path, text.replace(holds, () => ways[process.argv[2]]));
