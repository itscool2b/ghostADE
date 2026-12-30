import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { noticeItems } from "../chat/Banners";
import { ChatList } from "../chat/ChatList";
import { Notifications } from "../chat/Notifications";
import { searchSettings } from "../settings/settingsIndex";

const noop = () => {};

describe("the ways to Automations", () => {
  const button = (given: { open?: boolean; stopped?: number }) => {
    const html = renderToStaticMarkup(
      <ChatList
        chats={[]}
        error={null}
        selected={null}
        onSelect={noop}
        onNewChat={noop}
        onAutomations={noop}
        automationsOpen={given.open}
        automationsStopped={given.stopped}
      />,
    );
    return /<button[^>]*data-testid="automations-button".*?<\/button>/s.exec(html)?.[0] ?? "";
  };

  it("has a button in the sidebar that says whether the page is open", () => {
    expect(button({})).toContain('aria-label="Automations"');
    expect(button({})).toContain('aria-haspopup="dialog" aria-expanded="false"');
    expect(button({ open: true })).toContain('aria-expanded="true"');
    expect(button({})).not.toContain("g-status-dot");
  });

  it("marks the button when Ghost switched a schedule off, in its name too", () => {
    const marked = button({ stopped: 2 });
    expect(marked).toContain('aria-label="Automations, 2 switched off"');
    expect(marked).toContain('data-tip="Automations, 2 switched off"');
    expect(marked).toMatch(/g-status-dot[^>]*data-tone="red"/);
  });

  it("leads from the bell: which one, why, the page, and an X that settles that one", () => {
    const items = noticeItems({
      storage: null,
      env: null,
      onRetryEnv: noop,
      recoveryNotice: null,
      onRecoveryDismissed: noop,
      notices: ["The login shell took too long."],
      onDismissNotice: noop,
      schedules: [
        {
          id: "s1",
          name: "Run the <b>benchmarks</b>",
          text: "Its last 3 runs failed. The last one: No GPU.",
          onOpen: noop,
          onDismiss: noop,
        },
      ],
    });
    expect(items.map(({ key, level }) => [key, level])).toEqual([
      ["notice:The login shell took too long.", undefined],
      ["schedule:s1", "warning"],
    ]);
    const html = renderToStaticMarkup(<Notifications items={items} />);
    expect(html).toContain('aria-label="Notifications, 2, one needs attention"');
    expect(html).toContain("Ghost switched off “Run the &lt;b&gt;benchmarks&lt;/b&gt;”");
    expect(html).toContain("Its last 3 runs failed. The last one: No GPU.");
    expect(html).toContain(">Open automations</button>");
  });

  it("is found in Settings by what a schedule is called elsewhere", () => {
    for (const word of ["schedule", "cron", "timer", "recurring", "every morning", "webhook"])
      expect(searchSettings(word)[0]).toMatchObject({ page: "remote" });
    expect(searchSettings("schedule").map(({ title }) => title)).toEqual([
      "New automation",
      "Automations",
    ]);
  });
});
