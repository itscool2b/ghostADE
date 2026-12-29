import { directoryId, type Group, relatedFeature } from "./feature-catalog";
import { Glyph } from "./home/Glyph";
import { Row } from "./pages/parts";
import { Arrow, SectionLink } from "./ui";

export { directoryId, GROUPS } from "./feature-catalog";

export function FeatureRows({
  group,
  home = false,
  onFollow,
}: {
  group: Group;
  home?: boolean;
  onFollow?: () => void;
}) {
  return (
    <ul className="page-rows" id={home ? directoryId(group.id) : undefined}>
      {group.entries.map(({ id, title, icon, copy }) => {
        const next = relatedFeature(id);
        return (
          <Row key={id} id={home ? directoryId(id) : id} title={title} mark={<Glyph name={icon} />}>
            <p>{copy}</p>
            <SectionLink
              className="feature-related text-link"
              href={`#${home ? directoryId(next.id) : next.id}`}
              onClick={onFollow}
            >
              {next.id === "sign-ins" ? "Agent sign-ins" : next.title}
              <Arrow />
            </SectionLink>
          </Row>
        );
      })}
    </ul>
  );
}
