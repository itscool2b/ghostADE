import { type CSSProperties, useEffect, useRef } from "react";
import { useReducedMotion } from "../motion";
import { Glyph, type GlyphName } from "./Glyph";
import { type PictureName, Shot } from "./Shot";
import { Perch } from "./Thread";

/** Pictures of the app, the whole window first. The rest stand round the heading (window.css). */
const VIEWS = [
  {
    name: "window",
    label: "Window",
    title: "Keep it all in view.",
    copy: "Your chats, the answer and the terminal share one window.",
    alt: "Ghost’s window: chats grouped by project, an answer from Claude Code and a development server running below it.",
  },
  {
    name: "browser",
    label: "Browser",
    title: "Point to a change.",
    copy: "Drag the divider to resize the page. Click Annotate to send a note with a screenshot and HTML.",
    alt: "Ghost’s Annotate tool on Cadence, an audio editor. The note asks to show the file size when you hover over Download.",
  },
  {
    name: "terminal",
    label: "Terminal",
    title: "Run the fix.",
    copy: "Start a server or run tests in the terminal below your chat.",
    alt: "The agent terminal docked under a chat with separate tabs for a test run and a development server.",
  },
  {
    name: "changes",
    label: "Diffs",
    title: "Check the diff.",
    copy: "Comment on any line. Undo the changes you don’t want.",
    alt: "A reviewer comments on a changed line of Sidebar.tsx and asks to keep the active chat in view.",
  },
  {
    name: "project",
    label: "Project",
    title: "Compare chats.",
    copy: "Track time, tokens and lines changed in each chat.",
    alt: "Project activity shows chats, turns, time worked, lines changed, tokens and activity over the last 30 days.",
  },
  {
    name: "environment",
    label: "Variables",
    title: "Set a variable once.",
    copy: "Every chat in the project gets it, with no restart.",
    alt: "The project’s Variables tab shows three variables, including one masked secret.",
  },
  {
    name: "dashboard",
    label: "Dashboard",
    title: "See all your chats.",
    copy: "See who’s working and who needs your input.",
    alt: "The dashboard shows chats by status and a year of changes made by agents.",
  },
  {
    name: "appearance",
    label: "Settings",
    title: "Set it up your way.",
    copy: "Every setting shows what it does before you choose it.",
    alt: "Settings previews the Ghost theme and the six available colorways.",
  },
] as const satisfies readonly {
  name: PictureName;
  label: string;
  title: string;
  copy: string;
  alt: string;
}[];

const GROUPS: readonly {
  name: string;
  items: readonly { id: string; glyph: GlyphName; title: string; copy: string }[];
}[] = [
  {
    name: "Project settings",
    items: [
      {
        id: "worktrees",
        glyph: "branch",
        title: "Git worktrees",
        copy: "Keep each chat’s edits on its own branch in a separate worktree.",
      },
      {
        id: "memory",
        glyph: "notes",
        title: "Shared memory",
        copy: "Review or undo changes to the project notes your agents share.",
      },
      {
        id: "secrets",
        glyph: "key",
        title: "Secrets",
        copy: "Secrets stay sealed on your computer. Chats receive the secrets you add. Only share what the project needs.",
      },
    ],
  },
  {
    name: "Working with agents",
    items: [
      {
        id: "queue",
        glyph: "queue",
        title: "Queue and steer",
        copy: "Send a follow-up now or queue it for the next turn.",
      },
      {
        id: "tasks",
        glyph: "tasks",
        title: "Background tasks",
        copy: "Check running commands and subagents above the message box.",
      },
      {
        id: "phone",
        glyph: "phone",
        title: "Mobile testing",
        copy: "Share an Android emulator or, on a Mac, an iPhone simulator with your agent.",
      },
      {
        id: "tui",
        glyph: "terminal",
        title: "Chat or terminal",
        copy: "Use your agent’s terminal and return to Chat with the same history.",
      },
    ],
  },
  {
    name: "Voice and appearance",
    items: [
      {
        id: "dictation",
        glyph: "mic",
        title: "Dictation",
        copy: "Turn speech into text on your computer.",
      },
      {
        id: "aloud",
        glyph: "speaker",
        title: "Read aloud",
        copy: "Listen to a reply with a voice that runs locally.",
      },
      {
        id: "canvas",
        glyph: "pencil",
        title: "Drawing",
        copy: "Sketch while you talk and send the drawing with your message.",
      },
      {
        id: "colorways",
        glyph: "drop",
        title: "Ghost colorways",
        copy: "Ghost, Void, Bone, Obsidian, Moss and Orchid each come in light and dark.",
      },
    ],
  },
];

/**
 * The window, and all that is in it. Where the browser can follow the scroll by itself, the picture
 * of the whole window fills the stage first and draws back until it is one of eight round the
 * heading; everywhere else the eight are simply there. Picking a name brings its picture forward
 * with what it says; it is a radio, so that works by keyboard and without scripts.
 */
export function Features() {
  const track = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();

  // On a phone the pictures are a row to be pushed along, which the keyboard has to be able to do.
  useEffect(() => {
    const box = row.current;
    if (!box || typeof ResizeObserver === "undefined") return;
    const sized = new ResizeObserver(() => {
      if (box.scrollWidth > box.clientWidth + 1) box.tabIndex = 0;
      else box.removeAttribute("tabindex");
    });
    sized.observe(box);
    return () => sized.disconnect();
  }, []);

  /** A picture picked while the window is still drawing back: the page goes on to where it has. */
  const settle = () => {
    const box = track.current;
    if (!box) return;
    const run = box.offsetHeight - window.innerHeight;
    const from = box.getBoundingClientRect().top + window.scrollY;
    const rest = from + run * 0.7;
    if (run > 200 && window.scrollY < rest)
      window.scrollTo({ top: rest, behavior: reduced ? "instant" : "smooth" });
  };
  const pick = (name: string) => {
    const all = track.current;
    const radio = all?.querySelector<HTMLInputElement>(`input[value="${name}"]`);
    if (!radio) return;
    // Pressed once more, a picture that stands in front goes back to its place.
    const next = radio.checked ? all?.querySelector<HTMLInputElement>('input[value="all"]') : radio;
    next?.click();
  };

  return (
    <section className="features" id="features" aria-labelledby="features-title" data-zone="">
      <div className="views-track" ref={track}>
        {/* biome-ignore lint/a11y/useSemanticElements: a row of pictures to scroll, not a form's fields. */}
        <div className="views" ref={row} role="group" aria-labelledby="features-title">
          <h2 className="title views-title" id="features-title">
            <span className="title-line">From the first edit</span>{" "}
            <span className="title-line">to the final review.</span>
          </h2>
          <div
            className="views-names"
            role="radiogroup"
            aria-label="Explore the workspace"
            onChange={settle}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              const all = event.currentTarget.querySelector<HTMLInputElement>('input[value="all"]');
              all?.click();
              all?.focus();
            }}
          >
            <label>
              <input className="sr-only" type="radio" name="workspace" value="all" defaultChecked />
              All
            </label>
            {VIEWS.map(({ name, label }) => (
              <label key={name}>
                <input
                  className="sr-only"
                  type="radio"
                  name="workspace"
                  value={name}
                  aria-describedby={`about-${name}`}
                />
                {label}
              </label>
            ))}
          </div>
          {VIEWS.map(({ name, title, copy, alt }, index) => (
            <div
              className="view"
              key={name}
              data-view={name}
              style={{ "--i": index } as CSSProperties}
            >
              {/* biome-ignore lint/a11y/noStaticElementInteractions: The same as its name in the row, which the keyboard has. */}
              {/* biome-ignore lint/a11y/useKeyWithClickEvents: The same as its name in the row, which the keyboard has. */}
              <div className="view-face" onClick={() => pick(name)}>
                <Shot name={name} alt={alt} />
              </div>
              <p className="view-note" id={`about-${name}`}>
                <strong>{title}</strong> {copy}
              </p>
            </div>
          ))}
        </div>
      </div>
      <div className="wrap library">
        <Perch className="library-perch" />
        {GROUPS.map(({ name, items }) => (
          <div className="library-group" key={name}>
            <h3 className="heading">{name}</h3>
            <ul>
              {items.map(({ id, glyph, title, copy }, index) => (
                <li key={id} id={id} data-reveal="rise" style={{ "--i": index } as CSSProperties}>
                  <Glyph name={glyph} />
                  <p>
                    <strong>{title}.</strong> {copy}
                  </p>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}
