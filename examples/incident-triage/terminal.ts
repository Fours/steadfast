// The example's log: the incident's narration, printed as terse lines with model text streaming
// in quotes. A sub-run's lines are indented under the step that started it. `--show` prints the
// same tree from the journals (show.ts).

import type { RunProgress, RunTimeline } from '@kylewillett/steadfast';
import { indentOf, INDENT, narrator } from './incident/narrate.ts';

/** What {@link terminal} watches for. */
export interface TerminalOptions {
  /**
   * Called each time a step of any run in the tree is wholly journaled, its response and every
   * tool result, with how many steps this process has seen finish so far, across the tree. It's
   * called after the step's last line is printed.
   */
  readonly onStepFinished?: (count: number) => void;
}

/** Prints a run's progress as it happens. */
export interface Terminal {
  /** What the journal says already, for a run this process resumes, so its calls have names. */
  learn(runId: string, timeline: RunTimeline): void;
  show(progress: RunProgress): void;
  /** Prints a line of the example's own, after any text that's streaming. */
  say(line: string): void;
}

export function terminal(options: TerminalOptions = {}): Terminal {
  const narration = narrator();
  // The text line being written, if any, as `runId step attempt`.
  let open: string | undefined;

  const close = () => {
    if (open !== undefined) process.stdout.write('"\n');
    open = undefined;
  };
  const say = (line: string) => {
    close();
    console.log(line);
  };

  return {
    learn: (runId, timeline) => {
      narration.learn(runId, timeline);
    },
    show(progress) {
      for (const told of narration.narrate(progress)) {
        if (told.kind === 'text') {
          const at = `${told.runId} ${String(told.step)} ${String(told.attempt)}`;
          if (open !== at) {
            close();
            process.stdout.write(`${indentOf(told.runId)}${' '.repeat(INDENT)}"`);
            open = at;
          }
          process.stdout.write(told.text);
          continue;
        }
        for (const line of told.detail) say(indentOf(told.runId) + line);
        if (told.stepsFinished !== undefined) options.onStepFinished?.(told.stepsFinished);
      }
    },
    say,
  };
}
