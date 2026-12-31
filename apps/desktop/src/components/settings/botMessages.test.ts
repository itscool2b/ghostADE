import { ASSISTANTS } from "@ghost/ui/graphite";
import { describe, expect, it } from "vitest";
import { type BotChoice, calledBot, kindOf } from "../../lib/botCard";
import {
  addressMessage,
  type BotMessage,
  byHand,
  byHandHere,
  type Given,
  givenWords,
  helperCommand,
  hereCommand,
  hereMessage,
  keyPlace,
  messageText,
  opens,
  ownPage,
  runsHere,
  type Step,
  takesMessage,
} from "./botMessages";

const ADDRESS = "https://onghost.dev/mcp/k7m2-9qd4";
const HERE = {
  program: "C:\\Users\\you\\AppData\\Local\\Ghost\\ghost.exe",
  file: "C:\\Users\\you\\AppData\\Local\\Ghost\\links\\bot-2.link",
};
const CHOICES: readonly BotChoice[] = [...ASSISTANTS.map((bot) => bot.id), "other"];

const times = (text: string, part: string) => text.split(part).length - 1;
const words = (step: Step) =>
  typeof step === "string"
    ? step
    : step.map((part) => (typeof part === "string" ? part : part.exact)).join("");

/**
 * What no message may hold: a key or a word for one, and the long addresses that are a password of
 * their own (`/api/remote/`), which a bot would keep in its chat for good.
 */
const holdsNoKey = (text: string) => {
  expect(text).not.toMatch(/bearer|authorization|password|secret|token|api[_ -]?key/i);
  expect(text).not.toContain("/api/remote/");
  // Nothing in it is long enough to be a key, but the paths and the addresses it is about.
  for (const word of text.split(/\s+/)) {
    if (/^"?([a-z]+:\/\/|[a-z]:\\)/i.test(word)) continue;
    expect(word.length, word).toBeLessThan(24);
  }
};

describe("the message a bot is linked by", () => {
  it("is Grok Bot's, word for word", () => {
    expect(messageText(addressMessage("grok", ADDRESS))).toBe(
      `Link yourself to Ghost, the app on my computer that runs my coding agents.

1. Add a custom connector called Ghost: https://onghost.dev/mcp/k7m2-9qd4 (remote MCP, OAuth). It needs no key, so never ask me for one.
2. Show me the sign-in. I approve it in Ghost.
3. Then call inbox and tell me what needs me.
4. Keep https://onghost.dev/skill.md as a skill.
5. If you can, create a Ghost webhook routine. Send its URL and key privately to wake_me, then return its proof. Never put the key in chat.

From then on, give my coding work to Ghost and tell me when it is done or needs me.`,
    );
  });

  const messaged = CHOICES.filter(takesMessage);

  it("is written for the bots that take one, and for any other", () => {
    expect(messaged).toEqual(["grok", "muse", "instinct", "hermes", "openclaw", "other"]);
    // The rest have a page of their own, which is opened instead: one or the other, for every bot.
    expect(CHOICES.filter((bot) => ownPage(bot) !== null)).toEqual(["poke", "dots", "claude"]);
  });

  it.each(messaged)(
    "for %s names the address once, in its first point, and holds no key",
    (bot) => {
      const message = addressMessage(bot, ADDRESS);
      const text = messageText(message);
      expect(times(text, ADDRESS)).toBe(1);
      expect(message.points[0]).toContainEqual({ exact: ADDRESS });
      // A mark right after it could be read as a part of it.
      expect(text).toMatch(new RegExp(`${ADDRESS}(\\s|$)`, "m"));
      // It asks for the sign-in, the first call and the skill, whichever bot it is.
      expect(text).toContain("I approve it in Ghost.");
      expect(text).toContain("Then call inbox");
      expect(text).toContain("https://onghost.dev/skill.md");
      holdsNoKey(text);
    },
  );

  it("shares the sign-in steps but offers the routine only to Grok", () => {
    const rest = ({ opening, points, closing }: BotMessage) => [
      opening,
      points.slice(1, 4),
      closing,
    ];
    const first = new Set(
      messaged.map((bot) => messageText(addressMessage(bot, ADDRESS)).split("\n")[2]),
    );
    expect(first.size).toBe(messaged.length);
    for (const bot of messaged) {
      expect(messageText(addressMessage(bot, ADDRESS)).includes("wake_me")).toBe(bot === "grok");
      expect(rest(addressMessage(bot, ADDRESS))).toEqual(rest(addressMessage("grok", ADDRESS)));
    }
  });

  it("carries the command for a bot on this computer, with a path and no key", () => {
    for (const bot of CHOICES.filter(runsHere)) {
      const text = messageText(hereMessage(bot, HERE));
      expect(times(text, hereCommand(bot, HERE))).toBe(1);
      expect(times(text, HERE.file)).toBe(1);
      expect(text).toContain("Then call inbox");
      // There is no address and nothing to sign in to: its calls never leave the computer.
      expect(text).not.toContain("/mcp/");
      expect(text).not.toMatch(/sign-in|oauth/i);
      holdsNoKey(text.replace(hereCommand(bot, HERE), ""));
    }
    expect(hereCommand("hermes", HERE)).toBe(
      `hermes mcp add ghost --command "${HERE.program}" --args --ghost-bot-helper --link-file "${HERE.file}"`,
    );
    expect(hereCommand("openclaw", HERE)).toBe(
      `openclaw mcp add ghost --command "${HERE.program}" --arg --ghost-bot-helper --arg --link-file --arg "${HERE.file}" --timeout 300`,
    );
    // What follows --args is the helper's whole command line, so it comes last.
    expect(hereCommand("hermes", { program: "/usr/bin/ghost", file: "/home/you/b.link" })).toMatch(
      / --args --ghost-bot-helper --link-file "\/home\/you\/b\.link"$/,
    );
    // Hermes loads a new server with /reload mcp. "/reload-mcp" is no command of its.
    const hermes = messageText(hereMessage("hermes", HERE));
    expect(hermes).toContain("/reload mcp");
    expect(hermes).toContain("answer Y");
  });
});

describe("the same by hand", () => {
  it.each(CHOICES)("gives %s its address once, with where it goes", (bot) => {
    const hand = byHand(bot, ADDRESS);
    expect(times(hand.copy, ADDRESS)).toBe(1);
    expect(hand.steps.length).toBeGreaterThan(1);
    expect(hand.command).toBe(bot === "hermes" || bot === "openclaw");
    expect(hand.copy).not.toMatch(/bearer|token|secret/i);
    // A command is one line, and one that every shell takes: no "&&", which PowerShell refuses.
    expect(hand.copy).not.toMatch(/[\n&]/);
  });

  it("says nothing of the dash that is no command of Hermes'", () => {
    const said = [...byHand("hermes", ADDRESS).steps, ...byHandHere("hermes")].map(words).join(" ");
    expect(said).toContain("/reload mcp");
    expect(said).not.toContain("/reload-mcp");
  });

  it("starts Ghost's helper for any other program here with the file, never the key", () => {
    expect(helperCommand(HERE)).toBe(
      `"${HERE.program}" --ghost-bot-helper --link-file "${HERE.file}"`,
    );
  });

  it("never sends a key into a chat", () => {
    for (const bot of CHOICES) {
      const place = keyPlace(bot);
      expect(/never into (the|a) chat/i.test(place) || bot === "dots", place).toBe(true);
    }
  });
});

describe("the line over what a bot is given", () => {
  const ways: readonly (Given | null)[] = [null, "along", "opened", "copied", "unopened"];

  it("says of a message what to do with it, and then what comes next", () => {
    const said = (given: Given | null) => givenWords("grok", "Grok Bot", given);
    expect(said(null)).toBe("Send this to Grok Bot. Nothing is linked until you approve it here.");
    expect(said("along")).toBe("Grok Bot has it in its box. Send it there, then approve it here.");
    expect(said("opened")).toBe("Copied. Paste it in Grok Bot, then approve it here.");
    expect(said("copied")).toBe("Copied. Send it to Grok Bot, then approve it here.");
    expect(said("unopened")).toBe("Copied, but Grok Bot did not open. Paste it there yourself.");
    expect(givenWords("other", "your bot", "along")).toMatch(/^Your bot has it/);
  });

  it("names the page an address goes to, for a bot that takes no message", () => {
    expect(givenWords("dots", "Dots", null)).toBe(
      "ChatGPT adds Ghost on its own page. Then you approve it here.",
    );
    expect(givenWords("claude", "Claude", "along")).toContain("opened with the address filled in");
    expect(givenWords("dots", "Dots", "opened")).toBe(
      "Copied. Paste the address in ChatGPT, then approve it here.",
    );
  });

  it("fits one line of the card for every bot, so nothing moves under it", () => {
    for (const bot of CHOICES)
      for (const given of ways) {
        const line = givenWords(bot, calledBot(bot), given);
        // 392px of the text the app is set in, which is 5.9px a letter on average.
        expect(line.length, line).toBeLessThanOrEqual(70);
      }
  });
});

describe("what the button opens", () => {
  it("is known for the bots with a page or an app, and for no other", () => {
    expect(CHOICES.filter((bot) => opens(bot) !== null)).toEqual([
      "grok",
      "muse",
      "instinct",
      "poke",
      "dots",
      "claude",
    ]);
    // The word that goes to the computer is the bot's id, and nothing for one it does not name.
    expect(CHOICES.map(kindOf)).toEqual([...ASSISTANTS.map((bot) => bot.id), ""]);
  });
});
