// A seed's faults in plain words, for the evals page's strip and its shrunk plans. Rehearsal's own
// kinds land on the process, its journal or its clock; Steadfast's (decision 0017) on the model or
// a tool. A plan is JSON, and a later Troupe can add kinds (Troupe's 0039), so a kind this doesn't
// know is still shown, as "something else".
import type { Fault, FaultPlan } from '@kylewillett/troupe/rehearsal';

/** What a fault lands on, which the strip colours it by. */
export type FaultGroup = 'process' | 'journal' | 'clock' | 'model' | 'tool' | 'other';

/** One fault, as the page shows it. */
export interface FaultWords {
  readonly group: FaultGroup;
  /** What happens, in a short sentence with no full stop. */
  readonly words: string;
  /** When it begins, in ms of the run. */
  readonly at: number;
  /** How long it lasts, in ms. 0 for one that's over at once, such as a clock's jump. */
  readonly ms: number;
}

/** Steadfast's own kinds, by name (decision 0017's `StepFault`). */
const OWN: Readonly<Record<string, { group: FaultGroup; words: string }>> = {
  rateLimited: { group: 'model', words: 'The model is rate limited' },
  overloaded: { group: 'model', words: 'The model is overloaded' },
  modelHang: { group: 'model', words: 'The model hangs until its call times out' },
  streamCut: { group: 'model', words: "The model's answer is cut off part way" },
  modelError: { group: 'model', words: 'The model refuses the request' },
  toolError: { group: 'tool', words: 'A tool fails before it does anything' },
  toolHang: { group: 'tool', words: 'A tool hangs past its timeout' },
  toolCrash: { group: 'tool', words: 'A tool does its work, then crashes before it returns' },
};

const DISK: Readonly<Record<string, string>> = {
  slow: 'The journal is slow',
  hang: 'The journal stops answering',
  error: 'Some journal writes fail',
  lostReplies: 'Some journal writes land, and their replies are lost',
};

const seconds = (ms: number): string => `${String(Math.round(ms / 100) / 10)} s`;
const later = (ms: number): string => (ms < 100 ? 'at once' : `${seconds(ms)} later`);

/** One fault in words. */
export function faultWords(fault: Fault): FaultWords {
  const f = fault as Fault & Readonly<Record<string, unknown>>;
  const at = f.at;
  const lasting = typeof f.ms === 'number' ? f.ms : 0;
  if (typeof f.own === 'string') {
    const own = OWN[f.own] ?? { group: 'other', words: `Something else (${f.own})` };
    return { ...own, at, ms: lasting };
  }
  if (typeof f.kill === 'string') {
    const after = typeof f.restartAfterMs === 'number' ? f.restartAfterMs : 0;
    return {
      group: 'process',
      words: `The process is killed, and starts again ${later(after)}`,
      at,
      ms: after,
    };
  }
  if (typeof f.pause === 'string') {
    return {
      group: 'process',
      words: `The process freezes for ${seconds(lasting)}`,
      at,
      ms: lasting,
    };
  }
  if (typeof f.leave === 'string') {
    const after = typeof f.rejoinAfterMs === 'number' ? f.rejoinAfterMs : 0;
    return {
      group: 'process',
      words: 'The process shuts down cleanly and starts again',
      at,
      ms: after,
    };
  }
  if (typeof f.disk === 'string') {
    return { group: 'journal', words: DISK[f.disk] ?? 'The journal misbehaves', at, ms: lasting };
  }
  if (typeof f.cut === 'string') {
    return { group: 'journal', words: 'The process loses its journal', at, ms: lasting };
  }
  if (typeof f.jump === 'number') {
    return { group: 'clock', words: `The clock jumps ${seconds(f.jump)} forward`, at, ms: 0 };
  }
  if (typeof f.drift === 'string' && typeof f.ppm === 'number') {
    return {
      group: 'clock',
      words: `The process's clock runs ${f.ppm >= 0 ? 'fast' : 'slow'}`,
      at,
      ms: lasting,
    };
  }
  return { group: 'other', words: 'Something else goes wrong', at, ms: lasting };
}

/** A plan in words, in its order. */
export function planWords(plan: FaultPlan): FaultWords[] {
  return plan.map(faultWords);
}
