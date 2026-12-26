import { readFileSync, writeFileSync } from "node:fs";
const path = "apps/ios/Ghost/Chat/ChatList.swift";
const screen = "apps/ios/Ghost/Chat/ChatScreen.swift";
const once = (file, from, to) => { const text = readFileSync(file, "utf8"); if (text.split(from).length !== 2) throw new Error("not there once: " + from); writeFileSync(file, text.replace(from, () => to)); };
const [way, long] = process.argv[2].split("+");
const kills = "            settle()\n            withTransaction(Self.atOnce) { position.scrollTo(y: window.top) }\n";
if (way === "none") once(path, kills, "            settle()\n");
if (way === "later") once(path, kills, "            settle()\n            Task { if let window = self.window { withTransaction(Self.atOnce) { self.position.scrollTo(y: window.top) } } }\n");
if (way === "user") once(path, kills, "            settle()\n            Task { if let window = self.window { withTransaction(Self.atOnce) { self.position.scrollTo(y: window.top) }; await Task.yield(); self.position.isPositionedByUser = true } }\n");
if (long) { once(screen, "list.grew(reduceMotion ? nil : .smooth)", "list.grew(reduceMotion ? nil : .linear(duration: 8))"); once(screen, "withAnimation(reduceMotion ? nil : .smooth) { list.toEnd() }", "withAnimation(reduceMotion ? nil : .linear(duration: 8)) { list.toEnd() }"); }
