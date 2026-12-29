import { directoryId, type Group } from "./feature-catalog";
import { Glyph } from "./home/Glyph";
import { Row } from "./pages/parts";

export { directoryId, GROUPS } from "./feature-catalog";

export function FeatureRows({ group, home = false }: { group: Group; home?: boolean }) {
  return (
    <ul className="page-rows" id={home ? directoryId(group.id) : undefined}>
      {group.entries.map(({ id, title, icon, copy }) => (
        <Row key={id} id={home ? directoryId(id) : id} title={title} mark={<Glyph name={icon} />}>
          <p>{copy}</p>
        </Row>
      ))}
    </ul>
  );
}
