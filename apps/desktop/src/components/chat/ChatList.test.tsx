import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ChatSummary, WorkspaceSnapshot } from "../../bindings";
import { chatSummary } from "../../lib/chat/testing";
import { ChatList, railChats } from "./ChatList";

const noop = () => {};
const workspace = {
  projects: [{ id: "p1", name: "Ghost", color: null, folders: [], created_at: 1, updated_at: 1 }],
  chats: [
    {
      chat: chatSummary("a", { title: "Fix login" }),
      project_id: "p1",
      folder_id: null,
      pinned: false,
      archived: false,
    },
  ],
} as unknown as WorkspaceSnapshot;

describe("the project checks in the sidebar", () => {
  const view = (needs: boolean, rail = false, answer = false) =>
    renderToStaticMarkup(
      <ChatList
        chats={[chatSummary("a", { title: "One chat", needs_attention: answer })]}
        checks={new Map([["a", { chat_id: "a", state: "failed", needs }]])}
        error={null}
        selected={null}
        onSelect={noop}
        onNewChat={noop}
        rail={rail}
      />,
    );
  it("asks only when nobody else will act on the failure", () => {
    expect(view(true)).toContain("Needs you");
    expect(view(true)).toContain("Checks failed");
    expect(view(false)).not.toContain("Needs you");
    expect(view(false)).toContain("Checks failed");
    expect(view(false, true)).toContain("checks failed");
  });
  it("does not hide a request for the person's answer", () => {
    const both = view(true, false, true);
    expect(both).toContain("Waiting for your answer");
    expect(both.match(/class="chat-attention-row"/g)).toHaveLength(1);
  });
});

describe("the sidebar while the app opens", () => {
  it("shows the lists kept from the last launch as its rows, at once and without a note", () => {
    const html = renderToStaticMarkup(
      <ChatList
        chats={[chatSummary("a", { title: "Fix login" })]}
        organization={workspace}
        error={null}
        selected={null}
        onSelect={noop}
        onNewChat={noop}
        opening
      />,
    );
    expect(html).toContain("Fix login");
    expect(html).toContain("Ghost");
    expect(html).not.toContain("chats-skeleton");
    expect(html).not.toContain("chats-opening");
    expect(html).not.toContain("chats-error");
    expect(html).not.toContain("aria-busy");
  });

  it("draws no placeholder on its first frame: a list that answers at once never flashes one", () => {
    const html = renderToStaticMarkup(
      <ChatList
        chats={null}
        error={null}
        selected={null}
        onSelect={noop}
        onNewChat={noop}
        opening
      />,
    );
    expect(html).not.toContain("chats-skeleton");
    expect(html).not.toContain("chats-opening");
    expect(html).toContain('aria-busy="true"');
    // Nothing claims the profile is empty before the database has said so.
    expect(html).not.toContain("will appear here");
  });

  it("keeps a real fault as an error, with the way to read the lists again", () => {
    const html = renderToStaticMarkup(
      <ChatList
        chats={null}
        error="The disk is full, so Ghost paused saving. Free some space, then try again."
        selected={null}
        onSelect={noop}
        onNewChat={noop}
        opening
        onRetry={noop}
      />,
    );
    expect(html).toContain('data-testid="chats-error"');
    expect(html).toContain("The disk is full, so Ghost paused saving.");
    expect(html).toContain(">Retry<");
    expect(html).not.toContain("aria-busy");
  });
});

describe("sidebar project order", () => {
  it("puts new and empty projects first without reordering pickers or promoting edits", () => {
    const [base] = workspace.projects;
    const [entry] = workspace.chats;
    if (!base || !entry) throw new Error("Expected a project and a chat");
    const projects = [
      { ...base, name: "Alpha", updated_at: 50 },
      { ...base, id: "p2", name: "Beta", created_at: 20 },
      { ...base, id: "p3", name: "Zulu", created_at: 20 },
    ];
    const chats = [chatSummary("a"), chatSummary("b")];
    const html = renderToStaticMarkup(
      <ChatList
        chats={chats}
        organization={{
          projects,
          chats: chats.map((chat, index) => ({
            ...entry,
            project_id: index === 0 ? "p1" : "p2",
            chat,
          })),
        }}
        error={null}
        selected={null}
        onSelect={noop}
        onNewChat={noop}
      />,
    );
    expect(html).toMatch(/>Zulu<.*>Beta<.*>Alpha</s);
    expect(html).toMatch(/data-test-chat-id="b".*?aria-keyshortcuts="Control\+1 Meta\+1"/s);
    expect(projects.map((p) => p.name)).toEqual(["Alpha", "Beta", "Zulu"]);
  });
});

describe("a chat that goes on by itself after a usage limit", () => {
  const list = (chat: Parameters<typeof chatSummary>[1]) =>
    renderToStaticMarkup(
      <ChatList
        chats={[chatSummary("a", { title: "Fix login", ...chat })]}
        error={null}
        selected={null}
        onSelect={noop}
        onNewChat={noop}
      />,
    );
  const at = Date.now() + 3_600_000;

  it("shows a clock with the time instead of a failure, and says it with the row", () => {
    const html = list({ status: "failed", goes_on_at: at });
    expect(html).toMatch(/aria-label="Goes on (?:at|tomorrow at) /u);
    expect(html).toMatch(/aria-description="Demo agent · Goes on /u);
    expect(html).not.toContain('data-tone="red"');
    expect(list({ status: "failed" })).toContain('data-tone="red"');
  });

  it("asks before it waits: a chat that needs you shows that", () => {
    const html = list({ needs_attention: true, goes_on_at: at });
    expect(html).toContain('data-tone="volt"');
    expect(html).not.toContain("goes-on-mark");
  });
});

describe("chats set aside until later", () => {
  const [project] = workspace.projects;
  if (!project) throw new Error("Expected a project");
  const inProject = (chats: readonly ChatSummary[], pinned: readonly string[] = []) =>
    ({
      projects: [project, { ...project, id: "p2", name: "Empty" }],
      chats: chats.map((chat) => ({
        chat,
        project_id: "p1",
        folder_id: null,
        pinned: pinned.includes(chat.id),
        archived: false,
      })),
    }) as WorkspaceSnapshot;
  const list = (props: Partial<Parameters<typeof ChatList>[0]> & { chats: ChatSummary[] }) =>
    renderToStaticMarkup(
      <ChatList
        organization={inProject(props.chats)}
        error={null}
        selected={null}
        onSelect={noop}
        onNewChat={noop}
        onNewProject={noop}
        onProjectNewChat={noop}
        onView={noop}
        onWake={noop}
        onChatOptions={noop}
        {...props}
      />,
    );
  const until = (at: number | null) => ({ snoozed: { set_at: 1, until: at } });
  const year = new Date().getFullYear() + 2;
  const far = until(new Date(year, 2, 4, 9).getTime());

  it("offers their list with how many there are, beside the archive, only while there are any", () => {
    const some = list({ chats: [chatSummary("a", { title: "Here" })], snoozed: 3 });
    expect(some).toMatch(/data-testid="chats-snoozed".*?Snoozed<span[^>]*>3<.*Archived chats/s);
    const none = list({ chats: [chatSummary("a", { title: "Here" })], snoozed: 0 });
    expect(none).not.toContain("chats-snoozed");
    expect(none).toContain("Archived chats");
  });

  it("shows them by when they come back, over what is pinned, and only the projects they are in", () => {
    const chats = [
      chatSummary("first", { title: "First", ...far }),
      chatSummary("pinned", { title: "Pinned", ...far }),
    ];
    const html = list({
      chats,
      organization: inProject(chats, ["pinned"]),
      view: "snoozed",
      snoozed: 2,
    });
    expect(html).toMatch(/>Snoozed<.*First.*Pinned.*Back to projects/s);
    expect(html).not.toContain(">Empty<");
    // Where another chat says how old it is: when it comes back. Its tip says it whole.
    expect(html).toContain(`Mar 4, ${year}</span>`);
    expect(html).toContain(`Set aside until Mar 4, ${year}, 9:00`);
    // It is a list to come back from, and not one to start in.
    expect(html).not.toMatch(/aria-label="New (project|chat in)/);
    expect(html).not.toContain("chats-snoozed");
  });

  it("brings one back with a button of its row, and has none on any other chat", () => {
    const chats = [
      chatSummary("a", { title: "Away", ...far }),
      chatSummary("b", { title: "Here" }),
    ];
    const html = list({ chats, view: "snoozed" });
    expect(html.match(/data-testid="chat-row-wake"/g)).toHaveLength(1);
    expect(html).toContain('aria-label="Bring back Away"');
  });

  it("says beside a time what the agent does meanwhile, and without a time that in its place", () => {
    const row = (extra: Partial<ChatSummary>) =>
      list({ chats: [chatSummary("a", { title: "Away", ...extra })], view: "snoozed" });
    const [timed, waiting] = [far, until(null)];
    expect(row(waiting)).toContain(">Until needed<");
    const working = row({ ...timed, status: "running" });
    expect(working).toContain('data-test-status="running"');
    expect(working).toMatch(/chat-row-status.*chat-row-time/s);
    const waitingOnIt = row({ ...waiting, status: "running" });
    expect(waitingOnIt).toContain("chat-row-status");
    expect(waitingOnIt).not.toContain("chat-row-time");
  });

  it("does not ask again for what it asked before it was set aside", () => {
    const asking = { title: "Asks", needs_attention: true };
    const needs = 'aria-label="Needs you"';
    expect(list({ chats: [chatSummary("a", asking)] })).toContain(needs);
    const html = list({ chats: [chatSummary("a", { ...asking, ...far })], view: "snoozed" });
    expect(html).toContain("Asks");
    expect(html).not.toContain(needs);
  });

  it("says when there are none", () => {
    const html = list({ chats: [], view: "snoozed" });
    expect(html).toContain("No snoozed chats.");
    expect(html).toContain("Back to projects");
    expect(list({ chats: [], view: "archived" })).toContain("No archived chats.");
  });

  it("counts on the Dashboard's row what the Dashboard shows, whichever list is open", () => {
    const busy = chatSummary("busy", { title: "Busy", status: "running" });
    const away = chatSummary("away", { title: "Away", status: "running", ...far });
    const html = list({ chats: [away], view: "snoozed", board: [busy], onDashboard: noop });
    expect(html).toContain('aria-label="Dashboard, 1 working"');
    expect(list({ chats: [away], view: "snoozed", board: [], onDashboard: noop })).toContain(
      'aria-label="Dashboard"',
    );
  });
});

describe("chats without a folder", () => {
  const entries = [
    { id: "a", title: "In a project", project_id: "p1" },
    { id: "b", title: "First thought", loose: true },
    { id: "c", title: "Second thought", loose: true, pinned: true },
  ];
  const chats = entries.map(({ id, title }) => chatSummary(id, { title }));
  const own = (id: string) => ({ id: `own-${id}`, name: "No folder", loose: true, folders: [] });
  const organization = {
    projects: [workspace.projects[0], own("b"), own("c")],
    chats: entries.map(({ id, project_id, loose, pinned }, index) => ({
      chat: chats[index],
      project_id: project_id ?? `own-${id}`,
      folder_id: null,
      pinned: pinned === true,
      archived: false,
      ...(loose ? { marks: { loose } } : {}),
    })),
  } as unknown as WorkspaceSnapshot;
  const draw = (more: Partial<Parameters<typeof ChatList>[0]> = {}) =>
    renderToStaticMarkup(
      <ChatList
        chats={chats}
        organization={organization}
        error={null}
        selected={null}
        onSelect={noop}
        onNewChat={noop}
        {...more}
      />,
    );
  const titles = (html: string) =>
    [...html.matchAll(/data-testid="chat-row-title"[^>]*>([^<]*)</g)].map((match) => match[1]);

  it("stand under Chats, over the projects, pinned ones first, and first for Ctrl+1 to 9", () => {
    const html = draw();
    expect(html).toMatch(/aria-label="Chats" data-testid="loose-chats".*aria-label="Projects"/s);
    expect(titles(html)).toEqual(["Second thought", "First thought", "In a project"]);
    expect(html).toMatch(/data-test-chat-id="c".*?aria-keyshortcuts="Control\+1 Meta\+1"/s);
    expect(html).toMatch(/data-test-chat-id="a".*?aria-keyshortcuts="Control\+3 Meta\+3"/s);
    // The project around each is not a project to see.
    expect(html.match(/data-testid="project-open"/g)).toHaveLength(1);
    expect(html).not.toContain("No folder");
  });

  it("have no heading while there is none", () => {
    expect(
      draw({ chats: chats.slice(0, 1), organization: { ...organization, chats: [] } }),
    ).not.toContain("loose-chats");
  });

  it("say so where a project's name would stand, once one needs the person", () => {
    const asking = chats.map((chat) =>
      chat.id === "b" ? { ...chat, needs_attention: true } : chat,
    );
    expect(draw({ chats: asking })).toMatch(
      /class="chat-attention".*First thought<small> · No folder<\/small>/s,
    );
  });

  it("have a menu of their own while it leads somewhere, and options alone in the archive", () => {
    const menus = (html: string) => html.match(/data-testid="chat-row-menu"/g)?.length ?? 0;
    expect(menus(draw({ onLoose: noop, onChatOptions: noop }))).toBe(2);
    expect(menus(draw({ onChatOptions: noop }))).toBe(0);
    const archive = draw({ view: "archived", onLoose: noop, onChatOptions: noop });
    expect(menus(archive)).toBe(0);
    expect(archive).not.toContain("loose-chats");
    expect(titles(archive)).toEqual(["Second thought", "First thought", "In a project"]);
  });

  it("leave a sidebar without projects its words, and say that no project is needed", () => {
    const html = draw({
      chats: chats.slice(1),
      organization: {
        projects: organization.projects.slice(1),
        chats: organization.chats.slice(1),
      },
    });
    expect(titles(html)).toEqual(["Second thought", "First thought"]);
    expect(html).toContain("No projects yet");
    expect(html).toContain("You do not need one to start a chat.");
  });
});

describe("the collapsed rail", () => {
  const chats = [
    chatSummary("idle", { title: "Idle" }),
    chatSummary("broken", { title: "Broken", status: "failed" }),
    chatSummary("busy", { title: "Busy", status: "running" }),
    chatSummary("asking", { title: "Asking", status: "running", needs_attention: true }),
    chatSummary("starting", { title: "Starting", status: "starting" }),
    chatSummary("lost", { title: "Lost", folder_state: "missing" }),
  ];
  const ids = (list: readonly { id: string }[]) => list.map((chat) => chat.id);

  it("keeps what asks for something: those that need you, then those at work, then those that failed", () => {
    expect(ids(railChats(chats, null))).toEqual(["asking", "busy", "starting", "broken", "lost"]);
  });

  it("always keeps the open chat, last when it asks for nothing, even when more ask than it holds", () => {
    expect(ids(railChats(chats, "idle"))).toEqual([
      "asking",
      "busy",
      "starting",
      "broken",
      "lost",
      "idle",
    ]);
    expect(ids(railChats(chats, "busy"))).toEqual(["asking", "busy", "starting", "broken", "lost"]);
    expect(ids(railChats(chats, "idle", 3))).toEqual(["asking", "busy", "idle"]);
    expect(ids(railChats(chats, null, 3))).toEqual(["asking", "busy", "starting"]);
    expect(railChats([chatSummary("calm")], null)).toEqual([]);
  });

  it("keeps a chat that goes on after its usage limit, with a clock and when it does", () => {
    const at = Date.now() + 3_600_000;
    const later = [
      chatSummary("idle", { title: "Idle" }),
      chatSummary("later", { title: "Later", status: "stopped", goes_on_at: at }),
      chatSummary("lost", { title: "Lost", goes_on_at: at, folder_state: "missing" }),
    ];
    expect(ids(railChats(later, null))).toEqual(["later", "lost"]);
    const html = renderToStaticMarkup(
      <ChatList chats={later} error={null} selected={null} onSelect={noop} onNewChat={noop} rail />,
    );
    expect(html).toMatch(/aria-label="Later, Demo agent, goes on (?:at|tomorrow at) /u);
    // A lost folder is said first: nothing goes on there. The other one's clock is in the rail and
    // in its row.
    expect(html).toContain('aria-label="Lost, Demo agent, folder missing"');
    expect(html.match(/data-testid="goes-on-mark"/gu)).toHaveLength(2);
  });

  it("names each chat by its title, its agent and how it stands; its tip is the title", () => {
    const html = renderToStaticMarkup(
      <ChatList chats={chats} error={null} selected="idle" onSelect={noop} onNewChat={noop} rail />,
    );
    expect(html).toContain('aria-label="Chats at work"');
    expect(html).toContain('aria-label="Asking, Demo agent, waiting for your answer"');
    expect(html).toContain('aria-label="Busy, Demo agent, working"');
    expect(html).toContain('aria-label="Broken, Demo agent, couldn&#x27;t start"');
    expect(html).toContain('aria-label="Lost, Demo agent, folder missing"');
    expect(html).toMatch(
      /aria-current="true" aria-label="Idle, Demo agent, ready" data-tip="Idle"/,
    );
    expect(html.match(/data-testid="rail-chat"/g)).toHaveLength(6);
  });

  it("draws no rail while nothing asks and no chat is open, nor while the sidebar is open", () => {
    const calm = renderToStaticMarkup(
      <ChatList
        chats={[chatSummary("calm", { title: "Calm" })]}
        error={null}
        selected={null}
        onSelect={noop}
        onNewChat={noop}
        rail
      />,
    );
    expect(calm).not.toContain("chat-rail");
    const open = renderToStaticMarkup(
      <ChatList chats={chats} error={null} selected="idle" onSelect={noop} onNewChat={noop} />,
    );
    expect(open).not.toContain("chat-rail");
    expect(open.match(/aria-current="true"/g)).toHaveLength(1);
  });
});
