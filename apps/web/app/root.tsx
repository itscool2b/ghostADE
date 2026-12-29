import type { ReactNode } from "react";
import {
  isRouteErrorResponse,
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
  useLocation,
  useRouteError,
} from "react-router";
import "@ghost/ui/graphite.css";
import face from "@ghost/ui/timeless-sans.woff2?url";
import "./styles/index.css";
import { BOOT_SCRIPT, Enhancements } from "./enhance";
import { ErrorPage, FAILED_META, MISSING_META } from "./error-page";
import { SiteFooter } from "./footer";
import { SiteHeader } from "./header";
import { PREVIEW_IMAGE, SITE_NAME } from "./meta";

const PREVIEW_ALT =
  "Ghost ADE. Agentic development. Run nine coding agents, switch agents mid-chat and review changes together.";

export function Layout({ children }: { children: ReactNode }) {
  const path = useLocation().pathname;
  // The remote page is a tool that fills the screen: it has no site header or footer, and it
  // wears the paired computer's own theme and appearance.
  const tool = path === "/remote" || path.startsWith("/remote/");
  return (
    // The site is always white (owner, 23 December 2026: "Restart the website with a really nice
    // white theme"): pinned on the root, so the shared tokens do not turn dark under a dark system,
    // with no switch and nothing stored.
    <html
      lang="en"
      className="g-root"
      data-theme={tool ? undefined : "light"}
      // The foot goes on from the close under the home page and is neutral under any other (footer.css).
      data-foot={tool ? undefined : path === "/" ? "close" : "page"}
      // The hashed boot script marks the root as scripted before React arrives.
      suppressHydrationWarning
    >
      <head>
        <meta charSet="utf-8" />
        {/* To the screen's edges on a phone lying down, where Safari would else leave a white strip
            beside every field. What there is to read keeps clear of the camera: by the page's margin
            (--s-gutter, base.css), and in Remote by its own (remote.css). */}
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="color-scheme" content={tool ? "light dark" : "light"} />
        <meta
          name="theme-color"
          media={tool ? "(prefers-color-scheme: light)" : undefined}
          content="#ffffff"
        />
        {/* Remote starts as light or as dark as the phone is, in Ghost's own theme; its paired computer
            supplies the bar's colour from then on (useLook in pages/remote.tsx). */}
        {tool && <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#08090b" />}
        <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
        <link rel="icon" type="image/png" sizes="32x32" href="/favicon.png" />
        <link rel="icon" type="image/png" sizes="48x48" href="/favicon-48.png" />
        <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
        {!tool && <link rel="manifest" href="/manifest.json" />}
        {/* The page's one face, asked for before the stylesheet names it. */}
        {!tool && (
          <link rel="preload" as="font" type="font/woff2" href={face} crossOrigin="anonymous" />
        )}
        {/* Link previews: the opening of the home page in miniature (public/og.jpg, made by
            scripts/product-images.mjs); each page adds its own title, line and address (meta.ts). */}
        <meta property="og:site_name" content={SITE_NAME} />
        <meta property="og:type" content="website" />
        <meta property="og:locale" content="en_US" />
        <meta property="og:image" content={PREVIEW_IMAGE} />
        <meta property="og:image:width" content="2400" />
        <meta property="og:image:height" content="1260" />
        <meta property="og:image:alt" content={PREVIEW_ALT} />
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="twitter:image" content={PREVIEW_IMAGE} />
        <meta name="twitter:image:alt" content={PREVIEW_ALT} />
        {/* One page fades into the next (base.css says how). Chromium asks for this as it shows the
            new page, now and then before it has read the stylesheet, and then drops the fade with an
            error: so it stands in the page itself. */}
        <style>
          {"@media (prefers-reduced-motion:no-preference){@view-transition{navigation:auto}}"}
        </style>
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: a fixed, hashed boot script. */}
        <script dangerouslySetInnerHTML={{ __html: BOOT_SCRIPT }} />
        <Meta />
        <Links />
      </head>
      {/* Every public page has the site's top bar and its foot (header.tsx, footer.tsx). */}
      <body className={tool ? undefined : "site"}>
        <a href="#main" className="skip">
          Skip to content
        </a>
        {tool ? null : <SiteHeader />}
        {children}
        {tool ? null : <SiteFooter />}
        <Enhancements key={path} />
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export default function App() {
  return <Outlet />;
}

/** Whether the router found nothing at the address. */
const missing = (error: unknown) => isRouteErrorResponse(error) && error.status === 404;

/** Nothing of its own for a page; for an error, what the error page says (error-page.tsx). */
export const meta = ({ error }: { error?: unknown }) =>
  error === undefined ? [] : missing(error) ? MISSING_META : FAILED_META;

export function ErrorBoundary() {
  return <ErrorPage missing={missing(useRouteError())} />;
}
