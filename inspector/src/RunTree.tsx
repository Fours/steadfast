// The tree: every run the page knows of, roots first, each sub-run indented under the run and step
// that delegated to it, with what it's doing in words. Finished runs stay, greyed.

import type { RunView } from './store/view.ts';
import { statusOf, tokensOf } from './words.ts';

/** What the tree shows, and what it tells the page. */
export interface RunTreeProps {
  readonly runs: readonly RunView[];
  /** The selected run's id. */
  readonly selected: string | undefined;
  readonly onSelect: (runId: string) => void;
  /** A run's name for people, such as "The log analyst". Default: its agent's name. */
  readonly nameOf?: (run: RunView) => string;
}

/** The agent tree, as a list of buttons, indented by depth. */
export function RunTree({ runs, selected, onSelect, nameOf = (r) => r.agent }: RunTreeProps) {
  if (runs.length === 0) {
    return <p className="rv-quiet">No runs yet. Start one, and it appears here.</p>;
  }
  return (
    <ul className="rv-tree" aria-label="Runs">
      {runs.map((run) => {
        const steps = run.steps.filter((s) => s.response !== undefined).length;
        return (
          <li
            key={run.runId}
            className="rv-tree-item"
            style={{ paddingInlineStart: `${String(run.depth * 1.25)}rem` }}
            data-finished={run.activity === 'finished' ? '' : undefined}
          >
            <button
              type="button"
              className="rv-tree-run"
              aria-current={run.runId === selected ? 'true' : undefined}
              onClick={() => {
                onSelect(run.runId);
              }}
            >
              <span className="rv-tree-name">{nameOf(run)}</span>
              <span className="rv-tree-status" data-activity={run.activity}>
                {statusOf(run)}
              </span>
              <span className="rv-tree-meta">
                {run.runId}
                {run.parent === undefined ? '' : `, from step ${String(run.parent.step)}`}. {steps}{' '}
                {steps === 1 ? 'step' : 'steps'}, {tokensOf(run.state.treeUsage)}
                {run.depth === 0 ? ' for the tree' : ''}.
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
