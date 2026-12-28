import { type FormEvent, useRef, useState } from "react";
import { type AdminError, admin, type Stats } from "./api";
import { Columns, countryName, Ranking, StatTile, systemName } from "./charts";
import { Segmented } from "./controls";
import { count, plural, shortDay, size, sum } from "./figures";

const SPANS = [
  { value: 7, label: "7 days" },
  { value: 30, label: "30 days" },
  { value: 90, label: "90 days" },
] as const;
type Span = (typeof SPANS)[number]["value"];

/**
 * The site's numbers (owner, 30 November 2026: "statistics about absolutely everything like how
 * many downloads, page visits"): downloads, copies of Ghost that ran and new copies from the site's
 * own counts; page views, visitors and countries from Cloudflare's traffic totals once a read-only
 * token is given; stars and each release's downloads from GitHub. One span, chosen above
 * everything, scopes every total and chart; a daily measure's tile is yesterday, the last whole
 * day, since a total of daily counts would count the same copy each day it ran.
 */
export function Numbers({
  stats,
  onReload,
}: {
  readonly stats: Stats;
  readonly onReload: () => Promise<void>;
}) {
  const [span, setSpan] = useState<Span>(30);
  const [reloading, setReloading] = useState(false);
  const slice = (values: readonly number[]) => values.slice(-span);
  /** The same total over the span before, when the days reach back that far. */
  const before = (values: readonly number[]) =>
    values.length >= span * 2
      ? `${count(sum(values.slice(-span * 2, -span)))} in the ${span} days before`
      : null;
  const yesterday = (values: readonly number[]) => values.at(-2) ?? 0;
  const today = (values: readonly number[]) => `${count(values.at(-1) ?? 0)} so far today`;
  const days = stats.days.slice(-span);
  const site = stats.site;
  const traffic = stats.traffic;
  return (
    <div className="numbers">
      <div className="numbers-bar">
        <Segmented label="Span" options={SPANS} value={span} onChange={setSpan} />
        <p className="numbers-span">
          {shortDay(days[0] ?? "")} to {shortDay(days.at(-1) ?? "")}, US Eastern days
        </p>
        <button
          type="button"
          className="btn btn-quiet"
          aria-disabled={reloading || undefined}
          onClick={() => {
            if (reloading) return;
            setReloading(true);
            void onReload().finally(() => setReloading(false));
          }}
        >
          {reloading ? "Reading…" : "Read again"}
        </button>
      </div>

      <div className="admin-cards stats" aria-busy={reloading}>
        {site ? (
          <>
            <StatTile
              label="Downloads"
              value={sum(slice(site.download))}
              note={before(site.download)}
            />
            <StatTile
              label="New copies"
              value={sum(slice(site.installed))}
              note={before(site.installed)}
            />
            <StatTile
              label="Copies that ran yesterday"
              value={yesterday(site.ran)}
              note={today(site.ran)}
            />
          </>
        ) : null}
        {traffic ? (
          <>
            <StatTile
              label="Page views"
              value={sum(slice(traffic.page_views))}
              note={before(traffic.page_views)}
            />
            <StatTile
              label="Visitors yesterday"
              value={yesterday(traffic.visitors)}
              note={today(traffic.visitors)}
            />
          </>
        ) : null}
        {stats.github ? <StatTile label="Stars on GitHub" value={stats.github.stars} /> : null}
      </div>

      {site ? (
        <section aria-labelledby="numbers-app">
          <div className="part-top">
            <h2 id="numbers-app">The app</h2>
            <p>
              Downloads through the site's buttons; copies of Ghost that ran on a day and copies
              counting themselves for the first time, from copies with automatic update checks on.
              All time: {plural(site.totals.download, ["download", "downloads"])},{" "}
              {plural(site.totals.installed, ["new copy", "new copies"])}.
            </p>
          </div>
          <div className="admin-cards">
            <Columns
              title="Downloads"
              unit={["download", "downloads"]}
              days={days}
              values={slice(site.download)}
            />
            <Columns
              title="Copies that ran"
              unit={["copy", "copies"]}
              days={days}
              values={slice(site.ran)}
            />
            <Columns
              title="New copies"
              unit={["new copy", "new copies"]}
              days={days}
              values={slice(site.installed)}
            />
            <Ranking
              title="Downloads by system, last 30 days"
              shares={site.downloads_by_system}
              name={systemName}
            />
            <Ranking
              title="Copies by system, last 30 days"
              shares={site.copies_by_system}
              name={systemName}
            />
            <Ranking
              title="Copies by version, last 30 days"
              shares={site.copies_by_version}
              name={(version) => `Ghost ${version}`}
            />
          </div>
        </section>
      ) : (
        <p className="numbers-error" role="status">
          The site's counts are not reachable from here.
        </p>
      )}

      <section aria-labelledby="numbers-site">
        <div className="part-top">
          <h2 id="numbers-site">The site</h2>
          {traffic ? (
            <p>
              Cloudflare's own totals for onghost.dev, by UTC day. The site sets no cookie and runs
              no analytics script; these are what Cloudflare counts as it serves the site. In these{" "}
              {span} days: {size(sum(slice(traffic.bytes)))} served,{" "}
              {plural(sum(slice(traffic.requests)), ["request", "requests"])},{" "}
              {plural(sum(slice(traffic.threats)), ["threat", "threats"])} stopped.
            </p>
          ) : null}
        </div>
        {stats.trafficError ? (
          <p className="numbers-error" role="alert">
            {stats.trafficError}
          </p>
        ) : null}
        <div className="admin-cards" data-across="2">
          {traffic ? (
            <>
              <Columns
                title="Page views"
                unit={["page view", "page views"]}
                days={days}
                values={slice(traffic.page_views)}
              />
              <Columns
                title="Visitors"
                unit={["visitor", "visitors"]}
                days={days}
                values={slice(traffic.visitors)}
              />
              <Ranking
                title="Requests by country, last 30 days"
                shares={traffic.countries}
                name={countryName}
              />
            </>
          ) : null}
          <Cloudflare connected={stats.cloudflare} onChange={onReload} />
        </div>
      </section>

      <section aria-labelledby="numbers-github">
        <div className="part-top">
          <h2 id="numbers-github">GitHub</h2>
          {stats.github ? (
            <p>
              Each release's files downloaded from GitHub (installers, and the packages installed
              copies update from), and its update manifest read by installed copies while it was the
              newest.
            </p>
          ) : null}
        </div>
        {stats.github ? (
          <div className="admin-cards" data-across="4">
            <StatTile label="Stars" value={stats.github.stars} />
            <StatTile label="Forks" value={stats.github.forks} />
            <StatTile label="Watching" value={stats.github.watchers} />
            <StatTile label="Open issues and PRs" value={stats.github.open_issues} />
            <div className="table-wrap">
              <table className="numbers-table">
                <caption className="chart-title">Releases</caption>
                <thead>
                  <tr>
                    <th scope="col">Release</th>
                    <th scope="col">Published</th>
                    <th scope="col">Files downloaded</th>
                    <th scope="col">Update checks</th>
                  </tr>
                </thead>
                <tbody>
                  {stats.github.releases.map((release) => (
                    <tr key={release.tag}>
                      <th scope="row">{release.tag.replace(/^v/, "Ghost ")}</th>
                      <td>
                        {release.published ? shortDay(release.published.slice(0, 10)) : "Not yet"}
                      </td>
                      <td>{count(release.files)}</td>
                      <td>{count(release.checks)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <p className="numbers-error" role="status">
            {stats.githubError ?? "GitHub's numbers are not here yet."}
          </p>
        )}
      </section>
    </div>
  );
}

/**
 * Gives the site a read-only Cloudflare token, or takes it back. The panel keeps the focus when
 * what it shows changes, so the keyboard is not sent back to the top of the page.
 */
function Cloudflare({
  connected,
  onChange,
}: {
  readonly connected: boolean;
  readonly onChange: () => Promise<void>;
}) {
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const run = async (action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
      await onChange();
      panel.current?.focus();
    } catch (failure) {
      setError((failure as AdminError).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="connect" ref={panel} tabIndex={-1}>
      {connected ? (
        <>
          <h3 className="chart-title">Cloudflare is connected</h3>
          <p>
            Page views and visitors are read with a read-only Cloudflare token the site keeps and
            never shows again.
          </p>
          <button
            type="button"
            className="btn btn-quiet"
            aria-disabled={busy || undefined}
            onClick={() => void run(() => admin.cloudflare(null))}
          >
            {busy ? "Forgetting…" : "Forget the token"}
          </button>
        </>
      ) : (
        <form
          className="connect-form"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            if (token.trim() === "") return;
            void run(async () => {
              await admin.cloudflare(token.trim());
              setToken("");
            });
          }}
        >
          <h3 className="chart-title">Page views and visitors</h3>
          <p>
            Cloudflare already counts the site's page views and visitors as it serves it. To show
            them here, make a read-only token at{" "}
            <a className="text-link" href="https://dash.cloudflare.com/profile/api-tokens">
              Cloudflare, API Tokens
            </a>
            : Create Token, Create Custom Token, permission Zone, Analytics, Read, for the zone
            onghost.dev. Paste it here once; the site checks it, keeps it, and never shows it again.
          </p>
          <div className="connect-row">
            <label className="field">
              <span className="field-label">Token</span>
              <input
                className="field-input mono"
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={token}
                onChange={(event) => setToken(event.target.value)}
              />
            </label>
            <button
              type="submit"
              className="btn btn-primary"
              aria-disabled={busy || token.trim() === "" || undefined}
            >
              {busy ? "Checking…" : "Connect"}
            </button>
          </div>
        </form>
      )}
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
