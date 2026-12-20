/** The site's address (the Worker's `SITE`). */
export const SITE = "https://onghost.dev";
export const SITE_NAME = "Ghost ADE";
export const PREVIEW_IMAGE = `${SITE}/og.jpg`;

/** Public pages share their title, description and canonical address with link previews. */
export function pageMeta({
  title,
  description,
  path,
}: {
  title: string;
  description: string;
  path: string;
}) {
  const url = `${SITE}${path}`;
  return [
    { title },
    { name: "description", content: description },
    { property: "og:title", content: title },
    { property: "og:description", content: description },
    { property: "og:url", content: url },
    { name: "twitter:title", content: title },
    { name: "twitter:description", content: description },
    { tagName: "link", rel: "canonical", href: url },
  ];
}
