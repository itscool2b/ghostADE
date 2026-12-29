import { type ComponentType, useState } from "react";
import catalog from "#release-catalog";
import { Disclosure } from "../ui";

/** Keep the archive out of the initial page bundle and the latest release in the HTML. */
export function Updates() {
  const { release } = catalog;
  const [Archive, setArchive] = useState<ComponentType | null>(null);
  const [failed, setFailed] = useState(false);
  return (
    <section className="updates wrap" id="changelog" aria-labelledby="updates-title">
      <h2 className="title" id="updates-title">
        Changelog
      </h2>
      <div className="updates-body">
        {release && (
          <>
            <h3 className="heading">Ghost {release.version}</h3>
            <p className="release-notes">{release.notes}</p>
          </>
        )}
        <Disclosure
          className="all-changes"
          summary="Browse all changes"
          onToggle={(event) => {
            if (!event.currentTarget.open || Archive) return;
            setFailed(false);
            void import("./Archive")
              .then((module) => setArchive(() => module.Archive))
              .catch(() => setFailed(true));
          }}
        >
          {Archive ? (
            <Archive />
          ) : (
            <>
              {!failed && (
                <p className="script-loading" role="status">
                  Loading changes…
                </p>
              )}
              <a className={failed ? "text-link" : "archive-fallback text-link"} href="/changelog">
                Open the full changelog
              </a>
            </>
          )}
        </Disclosure>
      </div>
    </section>
  );
}
