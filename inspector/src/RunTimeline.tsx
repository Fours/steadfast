// The selected run's timeline: its events in `seq` order, with their tags and the times they carry,
// and each compaction marked. The scrubber, by mouse or arrow keys, picks an event, and the steps
// show the run as it was after it. "Live" comes back to now.

import type { SelectedView } from './store/store.ts';
import type { RunView } from './store/view.ts';
import { changeOf, eventTime, timeOf } from './words.ts';

/** What the timeline shows, and what it tells the page. */
export interface RunTimelineProps {
  /** The selected run, live. */
  readonly run: RunView | undefined;
  readonly selected: SelectedView | undefined;
  /** Called with a `seq` to scrub to, or `undefined` for live. */
  readonly onScrub: (seq: number | undefined) => void;
  /**
   * Words to mark events with, by `seq`, shown before the event. The cluster page marks where each
   * incarnation of the run began writing, with the node it was on.
   */
  readonly marks?: ReadonlyMap<number, string>;
}

/** The scrubber and the list of events. */
export function RunTimeline({ run, selected, onScrub, marks }: RunTimelineProps) {
  if (run === undefined) return <p className="rv-quiet">Pick a run to see its timeline.</p>;
  const { events } = run;
  if (events.length === 0) return <p className="rv-quiet">Nothing journaled yet.</p>;
  const seq = selected?.seq;
  const at = seq ?? events.length;
  return (
    <div className="rv-timeline">
      <div className="rv-scrub">
        <label htmlFor="rv-scrubber">
          {seq === undefined
            ? `Live: event ${String(events.length)} of ${String(events.length)}`
            : `Event ${String(seq)} of ${String(events.length)}`}
        </label>
        <input
          id="rv-scrubber"
          type="range"
          aria-label="Event"
          min={1}
          max={events.length}
          step={1}
          value={at}
          onChange={(e) => {
            onScrub(Number(e.currentTarget.value));
          }}
        />
        <button
          type="button"
          disabled={seq === undefined}
          onClick={() => {
            onScrub(undefined);
          }}
        >
          Live
        </button>
      </div>
      <ol className="rv-events" aria-label="Events">
        {events.map(({ seq: s, event }) => {
          const time = eventTime(event);
          const mark = marks?.get(s);
          const compacted = event.type === 'transcriptCompacted';
          return (
            <li
              key={s}
              aria-current={s === seq ? 'step' : undefined}
              data-compaction={compacted ? '' : undefined}
            >
              {mark === undefined ? null : <p className="rv-mark">{mark}</p>}
              <button
                type="button"
                className="rv-event"
                onClick={() => {
                  onScrub(s);
                }}
              >
                <span className="rv-seq">{s}</span>{' '}
                {compacted && <span className="rv-tag">Compacted</span>} <code>{event.type}</code>
                {time === undefined ? '' : <time> {timeOf(time)}</time>}{' '}
                <span className="rv-event-words">{changeOf(event, run.steps).words}</span>
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
