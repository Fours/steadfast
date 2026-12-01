// Who wrote each event. A run's events don't know about nodes (decision 0020), so to check from
// the journal that two incarnations of a run never wrote at once, each node tags every event it
// appends with its incarnation, `node:<address>#<uid>`. The tag goes in the same row as the event,
// in the same append, so it's there exactly when the event is. Runs never read tags, and the
// projections follow other tags, so nothing else changes.
import type { Persistence } from '@kylewillett/troupe/persistence';

/** The tag's prefix. */
export const NODE_TAG = 'node:';

/** `persistence`, with every event appended through it tagged `node:<node>`. */
export function tagWithNode(persistence: Persistence, node: string): Persistence {
  const { journal } = persistence;
  const tag = `${NODE_TAG}${node}`;
  return {
    ...persistence,
    journal: {
      append: (persistenceId, expectedSeq, events) =>
        journal.append(
          persistenceId,
          expectedSeq,
          events.map((e) => ({ ...e, tags: [...e.tags, tag] })),
        ),
      read: (persistenceId, fromSeq, limit) => journal.read(persistenceId, fromSeq, limit),
      readByTag: (t, afterOffset, limit) => journal.readByTag(t, afterOffset, limit),
    },
  };
}

/** The node that wrote an event, from its tags, or `undefined` if none says. */
export function writerOf(tags: readonly string[]): string | undefined {
  return tags.find((t) => t.startsWith(NODE_TAG))?.slice(NODE_TAG.length);
}
