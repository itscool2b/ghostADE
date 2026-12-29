import { FeatureRows, GROUPS } from "../feature-groups";
import { FeatureDiagram } from "../home/FeatureDiagram";
import { ProductTour } from "../home/ProductTour";
import { pageMeta } from "../meta";
import { Arrow, Page, SectionLink } from "../ui";
import { Part } from "./parts";
import { Index } from "./rail";

export const meta = () =>
  pageMeta({
    title: "Features · Ghost ADE",
    description:
      "Explore agent handoffs, parallel worktrees, Software Factory, browser and mobile testing, code review and remote access in Ghost.",
    path: "/features",
  });

const STOPS = GROUPS.map(({ id, label }) => ({ id, label }));

export default function FeaturesPage() {
  return (
    <Page
      wide
      title="Features."
      lead="Plan with one agent, build with another and review their work in Ghost."
    >
      <Index id="sections" label="Feature groups" summary="Jump to a section" stops={STOPS}>
        {GROUPS.map((group) => (
          <Part
            key={group.id}
            id={group.id}
            title={group.title}
            lead={<FeatureDiagram name={group.id} />}
          >
            <FeatureRows group={group} />
            <SectionLink className="index-return text-link" href="#sections">
              Back to sections <Arrow direction="up-right" />
            </SectionLink>
          </Part>
        ))}
      </Index>
      <ProductTour />
    </Page>
  );
}
