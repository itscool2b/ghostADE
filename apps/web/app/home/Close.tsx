import { useState } from "react";
import { Disclosure } from "../ui";
import { useInstallers } from "./Installers";

export function Close() {
  const [open, setOpen] = useState(false);
  const { release, action, status, choices } = useInstallers({ inline: true, visible: open });
  return (
    <section className="close" id="download" aria-labelledby="close-title">
      <div className="wrap close-copy">
        <div className="close-pitch" data-reveal="rise">
          <h2 className="title" id="close-title">
            Bring your agents to Ghost
          </h2>
          <p className="lead">
            {release
              ? "Free and open source for Windows, macOS and Linux."
              : "Installers for Windows, macOS and Linux are on the way."}
          </p>
          {status}
          {action && <div className="close-actions">{action}</div>}
        </div>
        <Disclosure
          className="expand close-files"
          summary={release ? "Installers and release notes" : "System requirements"}
          onToggle={(event) => setOpen(event.currentTarget.open)}
        >
          <div className="page page-column close-options">{choices}</div>
        </Disclosure>
      </div>
    </section>
  );
}
