import { type CSSProperties, type PointerEvent, useEffect, useRef } from "react";
import { useLocation } from "react-router";
import { useReducedMotion } from "../motion";
import { type Drawing, LibraryArt } from "./LibraryArt";
import { Perch } from "./Thread";

/** Twelve, in rows of four: what a chat has, what goes on while it works, and how it is yours. */
const ENTRIES: readonly { id: Drawing; title: string; copy: string }[] = [
  {
    id: "worktrees",
    title: "Git worktrees",
    copy: "Keep each chat’s edits on its own branch in a separate worktree.",
  },
  {
    id: "memory",
    title: "Shared memory",
    copy: "Review or undo changes to the project notes your agents share.",
  },
  {
    id: "secrets",
    title: "Secrets",
    copy: "Sealed on your computer. The project’s chats receive the ones you add.",
  },
  {
    id: "tui",
    title: "Chat or terminal",
    copy: "Use your agent’s terminal and return to Chat with the same history.",
  },
  {
    id: "queue",
    title: "Queue and steer",
    copy: "Send a follow-up now or queue it for the next turn.",
  },
  {
    id: "tasks",
    title: "Background tasks",
    copy: "Check running commands and subagents above the message box.",
  },
  {
    id: "phone",
    title: "Mobile testing",
    copy: "Share an Android emulator or, on a Mac, an iPhone simulator with your agent.",
  },
  {
    id: "games",
    title: "Game testing",
    copy: "Your agent plays the game you are building, step by step, and reads the frames.",
  },
  {
    id: "dictation",
    title: "Dictation",
    copy: "Say your message. It becomes text on your own computer.",
  },
  {
    id: "aloud",
    title: "Read aloud",
    copy: "Listen to a reply with a voice that runs locally.",
  },
  {
    id: "canvas",
    title: "Drawing",
    copy: "Sketch while you talk and send the drawing with your message.",
  },
  {
    id: "colorways",
    title: "Ghost colorways",
    copy: "Ghost, Void, Bone, Obsidian, Moss and Orchid each come in light and dark.",
  },
];

/** How much of the library is on screen when it first plays, and how far apart its drawings start. */
const SEEN = 0.3;
const APART = 90;
/** How long the page takes to get to an entry a link leads to. */
const TRAVEL = 700;

/** Plays an entry's drawing once, to its end, whatever the hand does meanwhile. */
function play(entry: Element | null) {
  if (!entry || entry.hasAttribute("data-plays")) return;
  entry.setAttribute("data-plays", "");
  const moves = entry.getAnimations({ subtree: true });
  void Promise.allSettled(moves.map((move) => move.finished)).then(() =>
    entry.removeAttribute("data-plays"),
  );
}

/**
 * What else is in the window: twelve small stages of one size on one ground. They play once in turn
 * as they come into view, and then only under a hand or when a link leads to one.
 */
export function Library() {
  const list = useRef<HTMLUListElement>(null);
  const reduced = useReducedMotion();
  const { hash } = useLocation();

  useEffect(() => {
    const node = list.current;
    if (!node || reduced || typeof IntersectionObserver === "undefined") return;
    const waits: ReturnType<typeof setTimeout>[] = [];
    const seen = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        seen.disconnect();
        for (const [index, one] of Array.from(node.children).entries())
          waits.push(setTimeout(play, APART * (index + 4), one));
      },
      { threshold: SEEN },
    );
    seen.observe(node);
    return () => {
      seen.disconnect();
      for (const wait of waits) clearTimeout(wait);
    };
  }, [reduced]);

  useEffect(() => {
    if (reduced || !hash) return;
    const entry = list.current?.querySelector(`[id="${CSS.escape(hash.slice(1))}"]`);
    if (!entry) return;
    const wait = setTimeout(play, TRAVEL, entry);
    return () => clearTimeout(wait);
  }, [hash, reduced]);

  const point = (event: PointerEvent<HTMLLIElement>) => {
    if (!reduced) play(event.currentTarget);
  };

  return (
    <div className="wrap library">
      <div className="library-head">
        <h3 className="page-title" data-reveal="rise">
          Everything around the code.
        </h3>
        <Perch className="library-perch" />
      </div>
      <ul ref={list}>
        {ENTRIES.map(({ id, title, copy }, index) => (
          <li
            key={id}
            id={id}
            data-reveal="rise"
            style={{ "--i": index % 4 } as CSSProperties}
            onPointerEnter={point}
          >
            <LibraryArt name={id} />
            <h4>{title}</h4>
            <p>{copy}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
