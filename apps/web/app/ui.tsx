import type { ComponentPropsWithoutRef, MouseEvent, ReactNode } from "react";
import { Link, useLocation } from "react-router";

/** The native disclosure works before hydration and in the static site. */
export function Disclosure({
  summary,
  children,
  onActivate,
  ...props
}: ComponentPropsWithoutRef<"details"> & {
  summary: ReactNode;
  onActivate?: (head: HTMLElement) => void;
}) {
  return (
    <details data-fold="" {...props}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: Native summary activates by keyboard and pointer. */}
      <summary className="disclosure" onClick={(event) => onActivate?.(event.currentTarget)}>
        {summary}
        <span className="disclosure-icon" aria-hidden="true">
          <span />
          <span />
        </span>
      </summary>
      <div className="disclosure-content">{children}</div>
    </details>
  );
}

export function openDestination(panel: HTMLDetailsElement) {
  panel.dataset.jump = "";
  panel.open = true;
  // Commit the open layout before restoring transitions for the next click.
  void panel.offsetHeight;
  delete panel.dataset.jump;
}

/** Pressed by keyboard. Firefox counts Enter on a link as a click, but by no pointer. */
const byKeyboard = ({ detail, nativeEvent }: MouseEvent) =>
  detail === 0 || (nativeEvent as PointerEvent).pointerType === "";

// ScrollRestoration returns to the same place. Return keyboard focus to the
// link there as well, without keeping a removed menu or search result alive.
const openers = new Map<string, WeakRef<HTMLAnchorElement>>();
export function restoreSectionFocus(key: string) {
  const link = openers.get(key)?.deref();
  openers.delete(key);
  if (!link?.isConnected) return;
  const folded = link.closest("details:not([open])");
  const target = folded ? folded.querySelector("summary") : link;
  target?.focus({ preventScroll: true });
}

/**
 * Same-document jumps get their own router history entries. Otherwise every native fragment
 * shares the "default" scroll position, even with a fragment visited on a different page.
 * Keep the ordinary link across documents and in the static HTML.
 */
export function SectionLink({
  href,
  onClick,
  ...props
}: Pick<
  ComponentPropsWithoutRef<"a">,
  | "aria-current"
  | "className"
  | "children"
  | "tabIndex"
  | "onClick"
  | "draggable"
  | "onPointerEnter"
  | "onFocus"
> & {
  href: string;
}) {
  const { pathname, key } = useLocation();
  if (!href.startsWith("#") && !(pathname === "/" && href.startsWith("/#"))) {
    return <a href={href} onClick={onClick} {...props} />;
  }
  return (
    <Link
      to={href}
      discover="none"
      {...props}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        onClick?.(event);
        const target = document.getElementById(event.currentTarget.hash.slice(1));
        if (!target) return;
        // A second visit to the same hash must reopen a previously collapsed section too.
        const panel = target.closest<HTMLDetailsElement>("details.expand");
        if (panel) openDestination(panel);
        openers.delete(key);
        if (!byKeyboard(event)) return;
        openers.set(key, new WeakRef(event.currentTarget));
        target.tabIndex = -1;
        target.focus({ preventScroll: true });
      }}
    />
  );
}

/** Shared page frame. Documents keep their introduction beside the text. */
export function Page({
  title,
  tone,
  lead,
  art,
  action,
  beside,
  wide = false,
  acts = false,
  children,
}: {
  title: string;
  tone?: string;
  lead?: ReactNode;
  /** Decorative. */
  art?: ReactNode;
  action?: ReactNode;
  beside?: ReactNode;
  wide?: boolean;
  /** It has a filled button of its own, so the foot shows none (footer.css). */
  acts?: boolean;
  children: ReactNode;
}) {
  return (
    <main
      id="main"
      className="page"
      data-layout={wide ? "wide" : "document"}
      data-acts={acts ? "" : undefined}
    >
      <div className="wrap page-column">
        <header className="page-head">
          <div className="page-copy">
            <h1 className="page-title">
              {title}
              {tone ? (
                <>
                  {" "}
                  <span>{tone}</span>
                </>
              ) : null}
            </h1>
            {lead ? <p className="page-lead">{lead}</p> : null}
          </div>
          {art ? (
            <div className="page-art" aria-hidden="true">
              {art}
            </div>
          ) : null}
          {action}
          {beside}
        </header>
        {children}
      </div>
    </main>
  );
}

const ARROWS = {
  right: "M2 6h8M6.5 2.5 10 6l-3.5 3.5",
  "up-right": "M4 3h5v5M9 3 3 9",
  down: "M6 2v8M2.5 6.5 6 10l3.5-3.5",
} as const;

/** A small arrow drawn on whole pixels, for links that move you somewhere. */
export function Arrow({ direction = "right" }: { direction?: keyof typeof ARROWS }) {
  return (
    <svg
      className="arrow"
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      aria-hidden="true"
      focusable="false"
    >
      <path d={ARROWS[direction]} />
    </svg>
  );
}
