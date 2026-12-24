import type { AgentBrandId } from "@ghost/ui";
import { Logo } from "@ghost/ui/graphite";
import { Glyph } from "./Glyph";
import { SpriteMark } from "./Sprite";

/** A stretch of code and what it is: a keyword, a string, a number, a function, a type, an attribute, a comment. */
type Ink = "k" | "s" | "n" | "f" | "t" | "a" | "c";
type Line = readonly (string | readonly [Ink, string])[];

const CODE: readonly Line[] = [
  [["k", "export function "], ["f", "Download"], "({ url }: ", ["t", "Props"], ") {"],
  [["k", "  const "], "size = ", ["f", "useFileSize"], "(url); ", ["c", "// asked once"]],
  [["k", "  return "], "("],
  ["    <a ", ["a", "href"], "={url} ", ["a", "title"], "={", ["s", "`${size} MB`"], "}>"],
  ["      Download"],
  ["    </a>"],
  ["  );"],
  ["}"],
];

const DIFF: readonly (readonly [kind: "" | "add" | "del", number: string, code: Line])[] = [
  ["", "7", [["k", "const "], "[size, setSize] = ", ["f", "useState"], "(", ["s", '""'], ");"]],
  ["", "8", [["f", "useEffect"], "(() => {"]],
  ["del", "9", ["  ", ["f", "fetch"], "(url).", ["f", "then"], "(measure);"]],
  ["add", "9", ["  ", ["f", "fetch"], "(url, { method: ", ["s", '"HEAD"'], " })"]],
  ["add", "10", ["    .", ["f", "then"], "((file) => ", ["f", "length"], "(file.headers))"]],
  [
    "add",
    "11",
    [
      "    .",
      ["f", "then"],
      "((n) => ",
      ["f", "setSize"],
      "((n / ",
      ["n", "1e6"],
      ").",
      ["f", "toFixed"],
      "(",
      ["n", "1"],
      ")));",
    ],
  ],
  ["", "12", ["}, [url]);"]],
  ["", "13", [["k", "return "], "size;"]],
];

const PROJECTS = [
  {
    name: "cadence",
    chats: [
      { title: "Show the file size", state: "open" },
      { title: "Trim the silences", state: "busy" },
      { title: "Export to MP3", state: "3h" },
    ],
  },
  {
    name: "website",
    chats: [
      { title: "New pricing page", state: "busy" },
      { title: "Fix the broken links", state: "1d" },
    ],
  },
] as const;

function Code({ line }: { line: Line }) {
  return line.map((piece, at) =>
    typeof piece === "string" ? (
      piece
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: a piece's place in a fixed line is its identity
      <span key={at} data-c={piece[0]}>
        {piece[1]}
      </span>
    ),
  );
}

/**
 * Ghost at rest with a chat, its changes and a terminal side by side, so that every kind of colour a
 * theme has is in sight. It wears whatever theme and appearance it stands in (theme-colors.css).
 */
export function AppLook({ agent, name }: { agent: AgentBrandId; name: string }) {
  return (
    <div className="ui app look-app" aria-hidden="true">
      <div className="app-side">
        <div className="app-dots">
          <i />
          <i />
          <i />
        </div>
        <p className="app-new">
          <Glyph name="compose" />
          New chat
        </p>
        {PROJECTS.map((project) => (
          <div className="app-project" key={project.name}>
            <p className="app-folder">
              <Glyph name="folder" />
              {project.name}
            </p>
            {project.chats.map(({ title, state }) => (
              <p className="app-chat" key={title} data-open={state === "open" ? "" : undefined}>
                <span>{title}</span>
                {state === "busy" ? (
                  <i className="app-busy" />
                ) : state === "open" ? null : (
                  <span className="app-when">{state}</span>
                )}
              </p>
            ))}
          </div>
        ))}
        <span className="app-ghost">
          <Logo size={27} />
        </span>
      </div>
      <div className="app-pane">
        <p className="app-title">
          <span>Show the file size</span>
          <span className="app-where">cadence</span>
        </p>
        <div className="app-turn">
          <p className="app-asked">Show the file size when someone points at Download.</p>
          <p className="app-step">
            <Glyph name="pencil" />
            <span className="mono">src/Download.tsx</span>
          </p>
          <pre className="look-code">
            {CODE.map((line, at) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a line's place in fixed code is its identity
              <span className="look-line" key={at}>
                <Code line={line} />
              </span>
            ))}
          </pre>
          <p className="app-answer">
            The button shows its size on hover. It asks for it once and keeps it.
          </p>
        </div>
        <div className="app-box">
          <p className="app-field">
            <span className="app-hint">Message {name}</span>
          </p>
          <p className="app-tools">
            <Glyph name="plus" />
            <Glyph name="shield" />
            <span className="app-tools-text">Ask for approval</span>
            <span className="app-agent">
              <SpriteMark agent={agent} size={16} />
              {name}
              <Glyph name="chevron" />
            </span>
            <span className="app-send">
              <Glyph name="up" />
            </span>
          </p>
        </div>
      </div>
      <div className="app-pane look-changes">
        <p className="app-title">
          <span className="look-tab" data-on="">
            Changes
          </span>
          <span className="look-tab">Files</span>
        </p>
        <p className="look-file">
          <Glyph name="file" />
          <span className="mono">src/useFileSize.ts</span>
          <span className="app-step-meta">
            <b data-tone="good">+3</b> <b data-tone="bad">−1</b>
          </span>
        </p>
        <pre className="look-diff">
          {DIFF.map(([kind, number, line]) => (
            <span className="look-line" key={kind + number} data-kind={kind || undefined}>
              <i>{number}</i>
              <Code line={line} />
            </span>
          ))}
        </pre>
        <pre className="look-terminal">
          <span className="look-line">
            <b data-c="p">❯</b> pnpm test download
          </span>
          <span className="look-line">
            <b data-c="g">✓</b> shows the size on hover <span data-c="y">12 ms</span>
          </span>
          <span className="look-line">
            <b data-c="g">✓</b> asks for it only once <span data-c="y">4 ms</span>
          </span>
          <span className="look-line">
            <span data-c="c">Tests</span> <b data-c="g">2 passed</b>
          </span>
          <span className="look-line">
            <b data-c="p">❯</b> <i />
          </span>
        </pre>
      </div>
    </div>
  );
}
