import { Wordmark } from "@ghost/ui/graphite";
import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router";
import { DirectoryLinks, menus } from "./footer";
import { Glyph } from "./home/Glyph";
import { GitHubMark, REPOSITORY } from "./repo";
import { Arrow, SectionLink } from "./ui";

function Menu({
  name,
  groups,
  mobile,
  current,
}: (typeof menus)[number] & { mobile: boolean; current: string }) {
  const hovering = useRef(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <details
      className="nav-group"
      name={mobile ? "mobile-navigation" : "desktop-navigation"}
      onPointerEnter={(e) => {
        if (mobile || e.pointerType !== "mouse") return;
        window.clearTimeout(timer.current);
        const menu = e.currentTarget;
        if (menu.open) return;
        const switching = menu.parentElement?.querySelector("details[open]");
        const show = () => {
          if (menu.open) return;
          hovering.current = true;
          menu.open = true;
        };
        // Allow a pass across the bar, or a diagonal path to the far column of an open menu.
        timer.current = window.setTimeout(show, switching ? 160 : 100);
      }}
      onPointerLeave={(e) => {
        if (mobile || e.pointerType !== "mouse") return;
        window.clearTimeout(timer.current);
        hovering.current = false;
        const menu = e.currentTarget;
        if (!menu.open) return;
        timer.current = window.setTimeout(() => {
          if (!menu.matches(":focus-within")) menu.open = false;
        }, 180);
      }}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: The native summary keeps Enter and Space. Arrows enter the list from either end. */}
      <summary
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          const menu = event.currentTarget.closest("details");
          if (!menu) return;
          event.preventDefault();
          window.clearTimeout(timer.current);
          hovering.current = false;
          menu.open = true;
          const links = menu.querySelectorAll("a");
          links[event.key === "ArrowUp" ? links.length - 1 : 0]?.focus();
        }}
        onClick={(e) => {
          window.clearTimeout(timer.current);
          if (e.detail && hovering.current && e.currentTarget.parentElement?.hasAttribute("open"))
            e.preventDefault();
          hovering.current = false;
        }}
      >
        {name}
        <Glyph name="chevron" />
      </summary>
      <div className="nav-panel">
        <div className="nav-products">
          {groups.map(({ heading, links }) => (
            <div key={heading}>
              <p>{heading}</p>
              <DirectoryLinks links={links} illustrated current={current} />
            </div>
          ))}
        </div>
      </div>
    </details>
  );
}

function Navigation({ mobile = false, current }: { mobile?: boolean; current: string }) {
  return (
    <nav className="nav-links" aria-label={mobile ? "Menu" : "Main"}>
      {menus.map((menu) => (
        <Menu key={menu.name} {...menu} mobile={mobile} current={current} />
      ))}
      <SectionLink
        href="/#features"
        aria-current={current === "/#features" || current === "/features" ? "location" : undefined}
      >
        Features
      </SectionLink>
      <SectionLink
        href="/#changelog"
        aria-current={
          current === "/#changelog" || current === "/changelog" ? "location" : undefined
        }
      >
        Changelog
      </SectionLink>
    </nav>
  );
}

export function SiteHeader() {
  const menu = useRef<HTMLDetailsElement>(null);
  const bar = useRef<HTMLElement>(null);
  const { pathname, hash } = useLocation();
  const path = pathname.replace(/\/+$/, "") || "/";
  // The fragment stays in the address after scrolling away from a link's destination.
  // Only mark the link while the destination is visible below the sticky header.
  const [current, setCurrent] = useState(path);
  useEffect(() => {
    const target = path === "/" && hash && document.getElementById(hash.slice(1));
    if (!target || !bar.current || typeof IntersectionObserver === "undefined") {
      setCurrent(path);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => setCurrent(entry?.isIntersecting ? path + hash : path),
      { rootMargin: `-${bar.current.offsetHeight}px 0px -1px` },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [path, hash]);

  // Default to quiet in the printed page. Once the page runs, the bar can take over when
  // neither the opening nor the close (or the way home on an error page) is in view.
  const [inBody, setInBody] = useState<boolean | null>(path === "/" ? true : null);
  const here = path === "/download";
  const quiet = inBody !== false || here || path === "/admin";
  useEffect(() => {
    const header = menu.current?.closest("header");
    if (!header || path === "/admin" || typeof IntersectionObserver === "undefined") return;
    const actions = document.querySelectorAll("main .btn-primary, .footer-call .btn");
    if (!actions.length) {
      setInBody(false);
      return;
    }
    const visible = new Set<Element>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) visible.add(entry.target);
          else visible.delete(entry.target);
        }
        setInBody(visible.size > 0);
      },
      { rootMargin: `-${header.offsetHeight}px 0px 0px` },
    );
    for (const action of actions) observer.observe(action);
    return () => observer.disconnect();
  }, [path]);

  useEffect(() => {
    const header = bar.current;
    if (!header) return;
    const close = (event: Event) => {
      const esc = event instanceof KeyboardEvent && event.key === "Escape";
      if (event instanceof KeyboardEvent && !esc) return;
      const link =
        event.type === "click" && event.target instanceof Element && event.target.closest("a");
      for (const details of header.querySelectorAll("details[open]")) {
        if (esc || link || !(event.target instanceof Node && details.contains(event.target))) {
          const restore = esc && details.contains(document.activeElement);
          details.removeAttribute("open");
          if (restore) details.querySelector("summary")?.focus();
        }
      }
    };
    const controller = new AbortController();
    for (const type of ["keydown", "pointerdown", "focusin", "click"])
      document.addEventListener(type, close, { signal: controller.signal });
    return () => controller.abort();
  }, []);
  // At the head of the home page the bar has no line under it until the page has moved.
  const bare = path === "/";
  useEffect(() => {
    const header = bar.current;
    if (!header || !bare) return;
    const moved = () => header.toggleAttribute("data-moved", window.scrollY > 24);
    moved();
    window.addEventListener("scroll", moved, { passive: true });
    return () => {
      window.removeEventListener("scroll", moved);
      header.removeAttribute("data-moved");
    };
  }, [bare]);
  return (
    <header
      ref={bar}
      className="site-nav"
      data-bare={bare ? "" : undefined}
      data-body-action={inBody ? "" : undefined}
    >
      <div className="wrap nav-bar">
        <a className="nav-home" href="/" aria-label="Ghost home">
          <Wordmark size={15} />
        </a>
        <Navigation current={current} />
        <div className="nav-end">
          <a className="btn btn-quiet nav-github" href={REPOSITORY} draggable={false}>
            <GitHubMark />
            GitHub
          </a>
          <SectionLink
            className={`btn ${quiet ? "btn-quiet" : "btn-primary"} nav-cta`}
            href="/#download"
            aria-current={here || current === "/#download" ? "location" : undefined}
          >
            Download <Arrow direction="down" />
          </SectionLink>
          <details className="nav-menu" ref={menu}>
            <summary className="nav-menu-button">
              <span className="sr-only">Menu</span>
              <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                <path className="nav-menu-bar" d="M2 5.5h12" />
                <path className="nav-menu-bar" d="M2 10.5h12" />
              </svg>
            </summary>
            <div className="nav-sheet">
              <Navigation mobile current={current} />
              <a href={REPOSITORY} className="btn btn-quiet btn-lg">
                <GitHubMark />
                GitHub
              </a>
              <SectionLink
                className={`btn ${here || inBody === null ? "btn-quiet" : "btn-primary"} btn-lg`}
                href="/#download"
                aria-current={here || current === "/#download" ? "location" : undefined}
              >
                Download Ghost <Arrow direction="down" />
              </SectionLink>
            </div>
          </details>
        </div>
      </div>
    </header>
  );
}
