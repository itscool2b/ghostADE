import catalog from "#release-catalog";
import { Agents } from "../home/Agents";
import { Faq } from "../home/Faq";
import { Features } from "../home/Features";
import { Games } from "../home/Games";
import { GetIt } from "../home/GetIt";
import { Hero } from "../home/Hero";
import { Night } from "../home/Night";
import { Shipped } from "../home/Shipped";
import { AgentSprite } from "../home/Sprite";
import { Statement } from "../home/Statement";
import { Stories } from "../home/Stories";
import { Themes } from "../home/Themes";
import { Thread } from "../home/Thread";
import { PREVIEW_IMAGE, pageMeta, SITE, SITE_NAME } from "../meta";
import { REPOSITORY } from "../repo";
import "../styles/theme-colors.css";

const description =
  "Run Claude Code, Codex, Grok Build and every other coding agent you use side by side in one desktop app for Windows, macOS and Linux. Free and MIT licensed.";

export const meta = () => [
  ...pageMeta({
    title: "Ghost ADE · One window for every coding agent",
    description,
    path: "/",
  }),
  {
    // React Router serializes and escapes this data when it renders <Meta />.
    "script:ld+json": {
      "@context": "https://schema.org",
      "@type": "WebSite",
      name: SITE_NAME,
      url: `${SITE}/`,
      inLanguage: "en",
      publisher: {
        "@type": "Organization",
        "@id": `${SITE}/#publisher`,
        name: "BASH.AI LLC",
        url: `${SITE}/`,
        logo: `${SITE}/icon-512.png`,
      },
      mainEntity: {
        "@type": "SoftwareApplication",
        name: SITE_NAME,
        alternateName: "Ghost",
        applicationCategory: "DeveloperApplication",
        publisher: { "@id": `${SITE}/#publisher` },
        downloadUrl: `${SITE}/download`,
        ...(catalog.release ? { softwareVersion: catalog.release.version } : {}),
        offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
        url: `${SITE}/`,
        description,
        image: PREVIEW_IMAGE,
        operatingSystem: ["Windows", "macOS", "Linux"],
        isAccessibleForFree: true,
        license: `${REPOSITORY}/blob/main/LICENSE`,
      },
    },
  },
];

/** The markup also serves as the complete, script-free product tour. */
export default function Home() {
  return (
    <main id="main" className="home">
      <AgentSprite />
      <Hero />
      <Agents />
      <Stories />
      <Statement />
      <Features />
      <Themes />
      <Night />
      <Games />
      <Shipped />
      <Faq />
      <GetIt />
      <Thread />
    </main>
  );
}
