import { Disclosure } from "../ui";
import { Changes, months } from "./Changes";

export function Archive() {
  return (
    <div className="archive">
      {months.map((month) => (
        <Disclosure className="archive-month" key={month.key} name="archive" summary={month.label}>
          <Changes month={month} />
        </Disclosure>
      ))}
    </div>
  );
}
