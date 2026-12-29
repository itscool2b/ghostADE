import { Ghost, Wordmark } from "@ghost/ui/graphite";
import { keepSummary } from "./home/disclosures";
import { ForSystem } from "./platform";
import { REPOSITORY } from "./repo";
import { Arrow, Disclosure, SectionLink } from "./ui";

const COLUMNS: readonly { heading: string; links: readonly { href: string; text: string }[] }[] = [
  {
    heading: "Product",
    links: [
      { href: "/features", text: "Features" },
      { href: "/#agents", text: "Agents" },
      { href: "/#factory", text: "Software Factory" },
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

/** The home page's closing field carries on under these links. Other pages share a neutral foot. */
export function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="wrap">
        <div className="footer-call">
          <p className="heading">Get Ghost for your desktop.</p>
          <a className="btn btn-primary" href="/download">
            <ForSystem>
              {(platform) => (platform ? `Download for ${platform}` : "Download Ghost")}
            </ForSystem>
          </a>
        </div>
        <div className="footer-main">
          <a className="footer-home" href="/" aria-label="Ghost home">
            <span className="footer-tile">
              <Ghost look />
            </span>
            <Wordmark mark={false} />
          </a>
          <nav className="footer-links" aria-label="Footer">
            {COLUMNS.map(({ heading, links }) => {
              const list = (
                <ul>
                  {links.map((link) => (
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
              );
              return (
                <div className="footer-col" key={heading}>
                  <p className="footer-heading">{heading}</p>
                  {list}
                  {/* A native fold on the phone keeps the download in view even without scripts. */}
                  <Disclosure
                    className="footer-fold"
                    name="footer"
                    summary={heading}
                    onActivate={keepSummary}
                  >
                    {list}
                  </Disclosure>
                </div>
              );
            })}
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
