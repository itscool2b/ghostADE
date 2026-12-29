import { Ghost, Wordmark } from "@ghost/ui/graphite";
import { keepSummary } from "./home/disclosures";
import { ForSystem } from "./platform";
import { REPOSITORY } from "./repo";
import { Arrow, Disclosure, SectionLink } from "./ui";

type Directory = { heading: string; links: [label: string, href: string][] };

const product: Directory = {
  heading: "Product",
  links: [
    ["Features", "/features"],
    ["Agents", "/#agents"],
    ["Handoff", "/#handoff"],
    ["Software Factory", "/#factory"],
    ["Remote access", "/#remote"],
  ],
};
const workspace: Directory = {
  heading: "Workspace",
  links: [
    ["Projects", "/features#projects"],
    ["Worktrees", "/features#worktrees"],
    ["Project memory", "/features#memory"],
    ["Terminal", "/features#terminal"],
    ["Preferences", "/features#preferences"],
  ],
};
const development: Directory = {
  heading: "Development",
  links: [
    ["Automation", "/features#automation"],
    ["Browser", "/features#annotate"],
    ["Mobile testing", "/features#phone"],
    ["Code review", "/features#diffs"],
    ["Plugins and MCP", "/features#plugins"],
  ],
};
const downloads: Directory = {
  heading: "Download",
  links: [
    ["Windows", "/download#windows"],
    ["macOS", "/download#macos"],
    ["Linux", "/download#linux"],
    ["Installation", "/download#before-you-install"],
  ],
};
const resources: Directory = {
  heading: "Resources",
  links: [
    ["Product tour", "/features#tour"],
    ["Changelog", "/changelog"],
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
        links: [...product.links.slice(1), ["Security", "/#trust"], ["FAQ", "/#faq"]],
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
          ["Feature overview", "/#features"],
          ["Supported agents", "/features#sign-ins"],
          ["Get Ghost", "/#download"],
          ["Installation", "/download#before-you-install"],
          ["All installers", "/download"],
        ],
      },
      { ...resources, links: resources.links.filter(([, url]) => url !== "/#faq") },
      legal,
    ],
  },
];

export function DirectoryLinks({ links }: Pick<Directory, "links">) {
  return (
    <ul>
      {links.map(([text, href]) => (
        <li key={text}>
          <SectionLink href={href}>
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
          <a className="btn btn-primary" href="/download">
            <ForSystem>
              {(platform) => (platform ? `Download for ${platform}` : "Download Ghost")}
            </ForSystem>
          </a>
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
