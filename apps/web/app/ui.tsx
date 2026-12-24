import { Boil } from "@ghost/ui/art";
import type { ComponentPropsWithoutRef, ReactNode } from "react";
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
    <details {...props}>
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
  "aria-current" | "className" | "children" | "tabIndex" | "onClick"
> & {
  href: string;
}) {
  const { pathname } = useLocation();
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
        if (event.detail) return;
        target.tabIndex = -1;
        target.focus({ preventScroll: true });
      }}
    />
  );
}

/**
 * An inner page, in the home page's language: a title in the serif at the statement's size (its
 * second sentence, `tone`, on its own line) and a grey line, then what the page is for. A `wide`
 * one keeps to the page's column, with the ghost (`art`) on the line under its title; a document has
 * its title beside it, and the ghost over that. Nothing else stands above a title.
 */
export function Page({
  title,
  tone,
  lead,
  art,
  wide = false,
  children,
}: {
  title: string;
  tone?: string;
  lead?: ReactNode;
  /** Decorative. */
  art?: ReactNode;
  wide?: boolean;
  children: ReactNode;
}) {
  const picture = (
    <div className={wide ? "page-art line-ghost" : "page-art"} aria-hidden="true">
      {art}
    </div>
  );
  return (
    <main id="main" className="page" data-layout={wide ? "wide" : "document"}>
      <div className="wrap page-column">
        <header className={art && wide ? "page-head line-head" : "page-head"}>
          {art && !wide ? picture : null}
          <div className="page-head-text">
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
          {art && wide ? picture : null}
        </header>
        {children}
      </div>
    </main>
  );
}

// Boil, the drawing in hand-drawn line that boils, is the art kit's (@ghost/ui/art): the desktop
// draws with the same hand. base.css (.boil) styles it here.
export { Boil };

/** A small arrow drawn on whole pixels, for links that move you somewhere. */
export function Arrow({ direction = "right" }: { direction?: "right" | "up-right" }) {
  const path = direction === "up-right" ? "M4 3h5v5M9 3 3 9" : "M2 6h8M6.5 2.5 10 6l-3.5 3.5";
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
      <path d={path} />
    </svg>
  );
}
