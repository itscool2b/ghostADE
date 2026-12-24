import { Ghost, Wordmark } from "@ghost/ui/graphite";
import { useLocation } from "react-router";
import { usePlatform } from "./platform";
import { REPOSITORY } from "./repo";
import { Arrow, SectionLink } from "./ui";

const COLUMNS: readonly { heading: string; links: readonly { href: string; text: string }[] }[] = [
  {
    heading: "Product",
    links: [
      { href: "/#features", text: "Features" },
      { href: "/#agents", text: "Agents" },
      { href: "/#factory", text: "Factory" },
      { href: "/#remote", text: "Remote access" },
    ],
  },
  {
    heading: "Resources",
    links: [
      { href: "/#faq", text: "FAQ" },
      { href: "/#trust", text: "Security" },
      { href: "/changelog", text: "Changelog" },
      { href: REPOSITORY, text: "GitHub" },
    ],
  },
  {
    heading: "Download",
    links: [
      { href: "/download#windows", text: "Windows" },
      { href: "/download#macos", text: "macOS" },
      { href: "/download#linux", text: "Linux" },
    ],
  },
  {
    heading: "Legal",
    links: [
      { href: "/privacy", text: "Privacy" },
      { href: "/terms", text: "Terms" },
      { href: "/third-party-notices", text: "Notices" },
      { href: "mailto:ghostade.support@gmail.com", text: "Contact" },
    ],
  },
];

/** The pages that end with a download of their own. */
const CLOSED = /^\/(download)?$/;

/**
 * The page's foot, laid out as Jack & Jill's: one panel to the end of the page, the lockup beside
 * the links, a line, and who makes it. Under the home page it goes on from the close, on the same
 * field; under any other page it has the neutral ground, and starts with the way to the app.
 */
export function SiteFooter() {
  const path = useLocation().pathname.replace(/(?!^)\/+$/, "");
  const platform = usePlatform();
  return (
    <footer className="site-footer">
      <div className="wrap">
        {CLOSED.test(path) ? null : (
          <div className="footer-call">
            <p className="heading">Bring your agents together.</p>
            <a className="btn btn-primary" href="/download">
              {platform ? `Download for ${platform}` : "Download Ghost"}
            </a>
          </div>
        )}
        <div className="footer-main">
          <a className="footer-home" href="/" aria-label="Ghost home">
            <span className="footer-tile">
              <Ghost look />
            </span>
            <Wordmark mark={false} />
          </a>
          <nav className="footer-links" aria-label="Footer">
            {COLUMNS.map((column) => (
              <div className="footer-col" key={column.heading}>
                <p className="footer-heading">{column.heading}</p>
                <ul>
                  {column.links.map((link) => (
                    <li key={link.text}>
                      <SectionLink href={link.href}>
                        {link.text}
                        {(link.href === REPOSITORY || link.href.startsWith("mailto:")) && (
                          <Arrow direction="up-right" />
                        )}
                      </SectionLink>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
        </div>
        <div className="footer-base">
          <p className="footer-legal" data-testid="footer-copyright">
            <span>© 2026 BASH.AI LLC. All rights reserved.</span>
            <span>
              Ghost ADE is a product of BASH.AI LLC. Source code is available under the{" "}
              <a href={`${REPOSITORY}/blob/main/LICENSE`}>MIT License</a>.
            </span>
          </p>
          <a href="#main" className="btn btn-quiet footer-top" aria-label="Back to top">
            <Arrow />
          </a>
        </div>
      </div>
    </footer>
  );
}
