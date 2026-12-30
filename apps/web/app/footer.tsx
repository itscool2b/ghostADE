import { Ghost, Wordmark } from "@ghost/ui/graphite";
import { keepSummary } from "./home/disclosures";
import { Glyph, type GlyphName } from "./home/Glyph";
import { ForSystem } from "./platform";
import { REPOSITORY } from "./repo";
import { Arrow, Disclosure, SectionLink } from "./ui";

type Directory = { heading: string; links: [label: string, href: string, icon?: GlyphName][] };

const product: Directory = {
  heading: "Product",
  links: [
    ["Features", "/#features"],
    ["Ecosystem", "/#subscriptions", "command"],
    ["Switch agents", "/#agents", "flow"],
    ["Software Factory", "/#factory", "fork"],
    ["Remote access", "/#remote", "phone"],
    ["Link a bot", "/bots", "flow"],
  ],
};
const workspace: Directory = {
  heading: "Workspace",
  links: [
    ["Projects", "/#projects"],
    ["Worktrees", "/#worktrees"],
    ["Project memory", "/#memory"],
    ["Terminal", "/#terminal"],
    ["Preferences", "/#preferences"],
    ["From Conductor", "/from/conductor"],
  ],
};
const development: Directory = {
  heading: "Development",
  links: [
    ["Automation", "/#automation"],
    ["Browser", "/#browser"],
    ["Mobile testing", "/#phone"],
    ["Code review", "/#diffs"],
    ["Plugins and MCP", "/#plugins"],
  ],
};
const downloads: Directory = {
  heading: "Download",
  links: [
    ["Windows", "/#windows"],
    ["macOS", "/#macos"],
    ["Linux", "/#linux"],
    ["Installation", "/#before-you-install"],
  ],
};
const resources: Directory = {
  heading: "Resources",
  links: [
    ["Product tour", "/#tour"],
    ["Compare apps", "/compare"],
    ["Changelog", "/#changelog"],
    ["FAQ", "/#faq"],
    ["GitHub", REPOSITORY],
    ["Contact", "mailto:ghostade.support@gmail.com"],
  ],
};
const legal: Directory = {
  heading: "Legal and trust",
  links: [
    ["Security", "/#trust"],
    ["Privacy", "/privacy"],
    ["Terms", "/terms"],
    ["Notices", "/third-party-notices"],
  ],
};

const COLUMNS = [product, workspace, development, downloads, resources, legal];

// Keep the header's routes in step with the footer directory.
export const menus: { name: string; groups: Directory[] }[] = [
  {
    name: "Product",
    groups: [
      {
        heading: "Overview",
        links: [
          ...product.links.slice(1),
          ["Security", "/#trust", "shield"],
          ["FAQ", "/#faq", "search"],
        ],
      },
      workspace,
      development,
    ],
  },
  {
    name: "Resources",
    groups: [
      {
        heading: "Getting started",
        links: [
          ["Feature overview", "/#features", "board"],
          ["Agents and subscriptions", "/#sign-ins", "key"],
          ["Get Ghost", "/#download", "screen"],
          ["Installation", "/#before-you-install", "file"],
          ["All installers", "/#installers", "folder"],
        ],
      },
      { ...resources, links: resources.links.filter(([, url]) => url !== "/#faq") },
      legal,
    ],
  },
];

export function DirectoryLinks({
  links,
  illustrated = false,
  current,
}: Pick<Directory, "links"> & { illustrated?: boolean; current?: string }) {
  return (
    <ul>
      {links.map(([text, href, icon]) => (
        <li key={text}>
          <SectionLink href={href} aria-current={current === href ? "location" : undefined}>
            {illustrated && icon && <Glyph name={icon} />}
            {text}
            {(href === REPOSITORY || href.startsWith("mailto:")) && <Arrow direction="up-right" />}
          </SectionLink>
        </li>
      ))}
    </ul>
  );
}

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="wrap">
        <div className="footer-call">
          <p className="heading">Get Ghost for your desktop.</p>
          <SectionLink className="btn btn-primary" href="/#download">
            <ForSystem>
              {(platform) => (platform ? `Download for ${platform}` : "Download Ghost")}
            </ForSystem>
          </SectionLink>
        </div>
        <nav className="footer-links" aria-label="Footer">
          {COLUMNS.map(({ heading, links }) => (
            <div className="footer-col" key={heading}>
              <p className="footer-heading">{heading}</p>
              <DirectoryLinks links={links} />
              <Disclosure
                className="footer-fold"
                name="footer"
                summary={heading}
                onActivate={keepSummary}
              >
                <DirectoryLinks links={links} />
              </Disclosure>
            </div>
          ))}
        </nav>
        <div className="footer-base">
          <a className="footer-home" href="/" aria-label="Ghost home">
            <span className="footer-tile">
              <Ghost look />
            </span>
            <Wordmark mark={false} />
          </a>
          <a href="#main" className="btn btn-quiet footer-top" aria-label="Back to top">
            <Arrow />
          </a>
        </div>
        <p className="footer-legal" data-testid="footer-copyright">
          <span>© 2026 BASH.AI LLC. All rights reserved.</span>
          <span>
            Ghost ADE is a product of BASH.AI LLC. Source code is available under the{" "}
            <a href={`${REPOSITORY}/blob/main/LICENSE`}>MIT License</a>.
          </span>
        </p>
      </div>
    </footer>
  );
}
