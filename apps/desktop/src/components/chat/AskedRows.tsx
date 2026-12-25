import type { AskedRow } from "../../lib/chat/asked";
import { useDisclosure } from "./DisclosureMemory";

/** One thing the request holds; a long text stands folded, and its button says how much there is. */
function Row({ row, id }: { readonly row: AskedRow; readonly id: string }) {
  const [open, setOpen] = useDisclosure(id, "input", false);
  return (
    <div>
      <dt>{row.key}</dt>
      <dd className="ui-mono">
        {row.more === null ? (
          row.text
        ) : (
          <>
            <div className="chat-asked-text" data-folded={!open}>
              {row.text}
            </div>
            <button
              type="button"
              className="chat-user-expand"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
            >
              {open ? "Show less" : row.more}
            </button>
          </>
        )}
      </dd>
    </div>
  );
}

/** What a request holds, each thing by the name its agent gives it (lib/chat/asked.ts). */
export function AskedRows({
  rows,
  id,
}: {
  readonly rows: readonly AskedRow[];
  /** Its request's, under which what was opened stays open (DisclosureMemory.tsx). */
  readonly id: string;
}) {
  if (rows.length === 0) return null;
  return (
    <dl className="chat-kv" data-testid="permission-input">
      {rows.map((row, at) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a request's rows are positional.
        <Row key={at} row={row} id={`${id}:${at}`} />
      ))}
    </dl>
  );
}
