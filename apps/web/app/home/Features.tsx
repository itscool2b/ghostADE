import type { CSSProperties } from "react";
import { Film } from "./Film";
import { Glyph, type GlyphName } from "./Glyph";
import { Perch } from "./Thread";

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
        id: "games",
        glyph: "game",
        title: "Game testing",
        copy: "Your agent plays the game you are building, one step at a time, and reads back the frames.",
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

/** One day in the window from beginning to end (Film.tsx), and all else that is in it. */
export function Features() {
  return (
    <section className="features" id="features" aria-labelledby="features-title" data-zone="">
      <div className="wrap features-head">
        <h2 className="title" id="features-title" data-reveal="rise">
          <span className="title-line">From the first edit</span>{" "}
          <span className="title-line">to the final review.</span>
        </h2>
      </div>
      <Film />
      <div className="wrap library" data-ground="">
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
