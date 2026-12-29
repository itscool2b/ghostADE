import { useInstallers } from "../home/Installers";
import { pageMeta } from "../meta";
import { Page } from "../ui";

export const meta = () =>
  pageMeta({
    title: "Download Ghost ADE · Windows, macOS and Linux",
    description:
      "Ghost for Windows, macOS and Linux: every installer with its requirements and checksum. Free and MIT licensed.",
    path: "/download",
  });

export default function Download() {
  const { release, action, status, choices } = useInstallers();
  return (
    <Page
      wide
      acts={Boolean(release)}
      title="Download Ghost ADE."
      lead={
        release
          ? `Version ${release.version} for Windows, macOS and Linux. Free and MIT licensed.`
          : "Installers for Windows, macOS and Linux are on the way."
      }
      action={action}
    >
      {status}
      {choices}
    </Page>
  );
}
