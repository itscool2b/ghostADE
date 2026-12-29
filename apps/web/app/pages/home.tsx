import catalog from "#release-catalog";
import { Agents } from "../home/Agents";
import { Close } from "../home/Close";
import { FactoryStory } from "../home/FactoryStory";
import { Faq } from "../home/Faq";
import { Features } from "../home/Features";
import { Hero } from "../home/Hero";
import { Plans } from "../home/Plans";
import { ProductTour } from "../home/ProductTour";
import { RemoteStory } from "../home/RemoteStory";
import { AgentSprite } from "../home/Sprite";
import { Updates } from "../home/Updates";
import { PREVIEW_IMAGE, pageMeta, SITE, SITE_NAME } from "../meta";
import { REPOSITORY } from "../repo";

const description =
  "Bring your own subscriptions and switch between nine coding agents in the same chat. Ghost is free and open source for Windows, macOS and Linux.";

export const meta = () => [
  ...pageMeta({
    title: "Ghost ADE · Ecosystem for all your agents",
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
        downloadUrl: `${SITE}/#download`,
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
    <main id="main" className="home" data-acts="">
      <AgentSprite />
      <Hero />
      <Plans />
      <Agents />
      <FactoryStory />
      <RemoteStory />
      <ProductTour wrap />
      <Features />
      <Faq />
      <Updates />
      <Close />
    </main>
  );
}
