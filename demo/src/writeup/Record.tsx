import type { ReactNode } from 'react';
import { recordUrl, troupeRecordUrl, type RecordId, type TroupeRecordId } from './records.ts';

/**
 * A link to one of Steadfast's decision records. With no children it reads as a citation,
 * "0008"; with children, the children are the link text.
 */
export function Record({ id, children }: { id: RecordId; children?: ReactNode }) {
  return (
    <a
      className={children === undefined ? 'record' : undefined}
      href={recordUrl(id)}
      data-record={id}
    >
      {children ?? id}
    </a>
  );
}

/** A citation of one of Troupe's records, "Troupe's 0041". */
export function TroupeRecord({ id }: { id: TroupeRecordId }) {
  return (
    <a className="record" href={troupeRecordUrl(id)} data-troupe-record={id}>
      Troupe’s {id}
    </a>
  );
}
