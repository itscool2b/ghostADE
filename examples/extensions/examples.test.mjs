import assert from "node:assert/strict";
import { test } from "node:test";
import { lastAnswer } from "./last-answer/main.mjs";
import { notify } from "./notify/notify.mjs";

test("last answer preserves Markdown and drops surrounding status", () => {
  assert.equal(
    lastAnswer(
      "Chat 123\nYou: Check it\nAgent: **Passed**\n\nAll tests.\nThe turn finished.\nMore facts.\n",
    ),
    "**Passed**\n\nAll tests.",
  );
  assert.throws(() => lastAnswer("Agent: This is partial.\nThe turn is still running."));
});
test("completion only, no chat or link, no redirects", async () => {
  let calls = 0;
  const send = async (url, options) => {
    assert.equal(url.hostname, "example.invalid");
    assert.equal(options.redirect, "error");
    assert.deepEqual(JSON.parse(options.body), { event: "chat_finished" });
    calls++;
    return { ok: true };
  };
  await notify("https://example.invalid/hook", send);
  await assert.rejects(() => notify("http://example.invalid/hook", send));
  assert.equal(calls, 1);
});
