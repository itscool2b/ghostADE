import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { Group } from "../feature-catalog";
import { directoryId, FeatureRows, GROUPS } from "../feature-groups";
import { FEATURE_NAMES } from "../feature-names";
import { Arrow, Disclosure, SectionLink } from "../ui";
import { keepSummary } from "./disclosures";
import { FeatureDiagram } from "./FeatureDiagram";
import { Glyph } from "./Glyph";

/** Project three separate editor windows onto the same drawing plane. */
function Worktrees() {
  return (
    <svg
      className="trees-art"
      viewBox="0 0 640 432"
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
    >
      <defs>
        <pattern id="tree-grid" width="44" height="22" patternUnits="userSpaceOnUse">
          <path d="M0 0L44 22M0 22L44 0" strokeWidth=".55" />
        </pattern>
        <g id="tree-editor">
          <rect width="336" height="214" y="6" rx="10" className="tree-paper" />
          <rect width="336" height="214" rx="10" className="tree-paper" />
          <path d="M0 29H336M91 29V214" />
          <path d="M16 15h1m9 0h1m9 0h1M306 15h1m8 0h1" strokeWidth="5" strokeLinecap="round" />
          <g strokeWidth="4" strokeLinecap="round">
            <path d="M14 48h48m-39 15h28m-28 15h48m-57 15h54m-45 15h40m-40 15h49m-58 15h35m-35 15h53m-53 15h42" />
            <path d="M109 48h20m11 0h49m10 0h35m-125 16h14m11 0h36m10 0h73m-144 32h41m9 0h19m-51 16h20m10 0h68m11 0h34m-143 16h20m10 0h46m11 0h26m-112 16h11m-30 16h66m11 0h14m-91 16h15" />
          </g>
        </g>
      </defs>
      <g className="tree-grid">
        <path
          d="M0 110 220 0H440L640 100V320L416 432H220L0 322Z"
          fill="url(#tree-grid)"
          stroke="none"
        />
      </g>
      {["main", "tests", "menu"].map((branch, i) => (
        <g key={branch} className="tree-layer">
          <g transform={`matrix(.9 -.45 .9 .45 72 ${324 - i * 66})`}>
            <use href="#tree-editor" />
            <path
              className="tree-code"
              pathLength="1"
              d="M109 48h20m70 0h35M134 64h36m-61 32h41m7 16h68m-68 16h46m-16 32h14"
              strokeLinecap="round"
              strokeWidth="4"
            />
          </g>
          <g transform={`translate(421 ${354 - i * 66}) skewY(-26.565)`}>
            <path
              className="tree-tag"
              d="M-15 0H0M7 -16H102Q109 -16 109 -9V9Q109 16 102 16H7Q0 16 0 9V-9Q0 -16 7 -16Z"
            />
            <circle cx="-15" r="3" fill="currentColor" />
            <text
              x="54"
              y="5"
              stroke="none"
              fill="currentColor"
              textAnchor="middle"
              className="mono"
            >
              {branch}
            </text>
          </g>
        </g>
      ))}
    </svg>
  );
}

function Memory() {
  return (
    <div className="memory-art" aria-hidden="true">
      <span>
        Use pnpm<span> in this project</span>.
      </span>
      <span>
        <Glyph name="check" /> Saved<span> to project memory</span>
      </span>
      <span>How do I start the app?</span>
      <span>
        Run <code className="mono">pnpm dev</code>
      </span>
    </div>
  );
}

/** Overlapping rows of terminal windows. One task has finished in the foreground. */
function Tasks() {
  return (
    <div className="tasks-art" aria-hidden="true">
      <svg
        viewBox="0 0 400 280"
        aria-hidden="true"
        preserveAspectRatio="xMidYMid slice"
        fill="none"
        stroke="currentColor"
        focusable="false"
      >
        <defs>
          <g id="task-window">
            <rect width="94" height="68" rx="6" className="tree-paper" />
            <path d="M9 8h.5m5 0h.5m5 0h.5" strokeLinecap="round" strokeWidth="3" />
          </g>
          <g id="task-run">
            {Array.from({ length: 8 }, (_, i) => i * 16).map((y) => (
              <use key={y} href="#task-window" x={y / 2} y={y} />
            ))}
          </g>
        </defs>
        {[-80, 40, 160, 280].map((x) => (
          <g key={x} transform={`translate(${x} -138)`}>
            <use href="#task-run" />
            <use href="#task-run" y="144" />
            <use href="#task-run" y="288" />
          </g>
        ))}
      </svg>
      <span className="task-result">
        <span>
          <Glyph name="terminal" /> <code className="mono">pnpm test</code>
        </span>
        <span>
          <Glyph name="check" /> <span>12 tests passed</span>
        </span>
      </span>
    </div>
  );
}

const PANELS = [
  {
    id: "worktrees",
    image: <Worktrees />,
    copy: "Give each chat its own branch and folder.",
  },
  {
    id: "memory",
    image: <Memory />,
    copy: "Share project decisions across chats.",
  },
  { id: "tasks", image: <Tasks />, copy: "Keep working while your tests run." },
] as const;

/** Keep these examples in sync with the names people can search for. */
const EXAMPLES: Record<Group["id"], string[]> = {
  agents: ["models", "handoffs", "queue"],
  projects: ["worktrees", "memory", "secrets"],
  automation: ["coordination", "routines", "webhooks"],
  tools: ["terminal", "tasks", "browser"],
  review: ["annotate", "phone", "diffs"],
  remote: ["pairing", "requests", "assistants"],
  preferences: ["profiles", "dictation", "colorways"],
};

function FeatureCount({ group }: { group: Group }) {
  const count = group.entries.length;
  return (
    <span className="feature-count">
      {count}
      <span> {count === 1 ? "feature" : "features"}</span>
    </span>
  );
}

/** Closing a tall group above a selection can move the new heading behind the sticky bar.
 * Finish just that fold before the new one opens and keep the heading under the pointer. */
function keepGroup(summary: HTMLElement) {
  const previous = summary
    .closest(".feature-directory")
    ?.querySelector<HTMLDetailsElement>("details[open]");
  const before = summary.getBoundingClientRect().top;
  if (previous && previous.getBoundingClientRect().bottom <= before) {
    previous.dataset.jump = "";
    previous.open = false;
    const after = summary.getBoundingClientRect().top;
    delete previous.dataset.jump;
    window.scrollBy({ top: after - before, behavior: "instant" });
  }
  keepSummary(summary);
}

/** Keep every tool in the document so native fragment navigation can open its disclosure. */
function Directory() {
  return (
    <div className="feature-directory" id="sections">
      {GROUPS.map((group, index) => {
        const next = GROUPS[index + 1];
        return (
          <Disclosure
            key={group.id}
            className="expand feature-group"
            name="feature-group"
            onActivate={keepGroup}
            summary={
              <>
                <FeatureDiagram name={group.id} />
                <span className="heading">{group.label}</span>
                <span className="feature-purpose">
                  {group.entries
                    .filter(({ id }) => EXAMPLES[group.id].includes(id))
                    .map(({ title }) => (
                      <span key={title}>{title}</span>
                    ))}
                </span>
                <FeatureCount group={group} />
              </>
            }
          >
            <FeatureRows group={group} home />
            <SectionLink
              className="feature-next text-link"
              href={next ? `#${directoryId(next.id)}` : "#subscriptions"}
            >
              {next ? `Next · ${next.label}` : "Back to the ecosystem"}
              <Arrow direction={next ? "right" : "up-right"} />
            </SectionLink>
          </Disclosure>
        );
      })}
    </div>
  );
}

const normalize = (value: string) => value.trim().toLowerCase().replace(/[-_]+/g, " ");
const total = GROUPS.reduce((sum, group) => sum + group.entries.length, 0);

function matches(query: string) {
  const terms = normalize(query).split(/\s+/);
  return GROUPS.map((group) => ({
    ...group,
    entries: group.entries.filter(({ title, copy }) => {
      const text = normalize(`${group.label} ${group.title} ${title} ${copy}`);
      return terms.every((term) => text.includes(term));
    }),
  }));
}

/** A SectionLink opens and focuses its destination during the click, before the route changes.
 * Restore every row first, including for links in the navigation and for browser Back. */
function useFeatureSearch() {
  const [query, setQuery] = useState("");
  const active = Boolean(query);
  const restore = useCallback(() => flushSync(() => setQuery("")), []);
  useEffect(() => {
    if (!active) return;
    const follow = (event: MouseEvent) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest("a") : null;
      // Restoring unmounts a result's link. Let its own SectionLink run first to keep keyboard focus.
      if (link?.closest(".feature-results")) return;
      if (link?.hash && link.origin === location.origin && link.pathname === location.pathname)
        restore();
    };
    document.addEventListener("click", follow, true);
    window.addEventListener("popstate", restore);
    return () => {
      document.removeEventListener("click", follow, true);
      window.removeEventListener("popstate", restore);
    };
  }, [active, restore]);
  return [query, setQuery, restore] as const;
}

export function Features() {
  const [query, setQuery, restore] = useFeatureSearch();
  const input = useRef<HTMLInputElement>(null);
  const results = query.trim() ? matches(query) : null;
  const count = results?.reduce((sum, group) => sum + group.entries.length, 0);
  function clear() {
    setQuery("");
    input.current?.focus({ preventScroll: true });
  }

  return (
    <section
      className="wrap feature-index"
      id="features"
      aria-labelledby="features-title"
      data-searching={results ? "" : undefined}
    >
      <div className="feature-head">
        <h2 className="title" id="features-title">
          All features
        </h2>
        <SectionLink href="#sections" className="text-link">
          Browse by category <Arrow direction="down" />
        </SectionLink>
        <search className="feature-search" aria-label="Feature directory">
          <Glyph name="search" />
          <input
            ref={input}
            type="search"
            autoComplete="off"
            aria-label="Search features"
            aria-controls="sections"
            placeholder={`Search ${total} features`}
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || !query || event.nativeEvent.isComposing) return;
              event.preventDefault();
              clear();
            }}
          />
          {query && (
            <button type="button" onClick={clear} aria-label="Clear search">
              <Glyph name="close" />
            </button>
          )}
        </search>
      </div>
      <p className="feature-status" role="status" data-empty={count === 0 || undefined}>
        {results &&
          (count
            ? `${count} ${count === 1 ? "feature" : "features"} found`
            : "No features found. Try a tool or category name.")}
      </p>
      {results && (
        <div className="feature-directory feature-results" id="sections">
          {results.map((group) => (
            <div className="feature-group" key={group.id} hidden={!group.entries.length}>
              <h3 className="heading">
                {group.label} <FeatureCount group={group} />
              </h3>
              <FeatureRows group={group} home onFollow={restore} />
            </div>
          ))}
        </div>
      )}
      <div className="feature-panels">
        {PANELS.map(({ id, image, copy }) => (
          <SectionLink className="feature-panel" href={`#${id}`} key={id} data-reveal="panel">
            <div className="feature-art">{image}</div>
            <div className="feature-caption">
              <h3 className="heading">
                {FEATURE_NAMES[id]} <Arrow direction="down" />
              </h3>
              <p>{copy}</p>
            </div>
          </SectionLink>
        ))}
      </div>
      {!results && <Directory />}
    </section>
  );
}
