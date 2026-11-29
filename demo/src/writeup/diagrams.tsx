// The write-up's three diagrams, hand-drawn in SVG with no chart library (milestone 3, T6): a run
// tree, recovery from a kill, and an approval's wait. They're tall rather than wide, so their text
// stays readable at a phone's width, and they take the page's colours, so they work in light and
// dark. Each says in words what it draws, for a screen reader.
import type { ReactNode } from 'react';

const WIDTH = 400;
const LINE = 18;

/** A figure: a title, the drawing, and a caption. */
function Diagram({
  id,
  title,
  caption,
  label,
  height,
  children,
}: {
  id: string;
  title: string;
  caption: ReactNode;
  label: string;
  height: number;
  children: ReactNode;
}) {
  return (
    <figure className="wu-figure" aria-labelledby={`${id}-title`} data-diagram={id}>
      <h3 id={`${id}-title`} className="wu-figure-title">
        {title}
      </h3>
      <svg
        className="diagram"
        viewBox={`0 0 ${String(WIDTH)} ${String(height)}`}
        role="img"
        aria-label={label}
      >
        {children}
      </svg>
      <figcaption className="wu-figure-desc">{caption}</figcaption>
    </figure>
  );
}

/** Lines of text, one under the other, from a baseline. */
function Lines({
  x,
  y,
  lines,
  className,
}: {
  x: number;
  y: number;
  lines: readonly string[];
  className?: string;
}) {
  return (
    <text x={x} y={y} className={className}>
      {lines.map((line, i) => (
        <tspan key={i} x={x} dy={i === 0 ? 0 : LINE}>
          {line}
        </tspan>
      ))}
    </text>
  );
}

// --- The run tree ---

interface TreeNode {
  readonly level: number;
  /** A run keeps a journal; a step is a child that makes one call, then stops. */
  readonly kind: 'run' | 'step';
  readonly label: string;
  readonly note: string;
}

const TREE: readonly TreeNode[] = [
  { level: 0, kind: 'run', label: 'Triage run', note: 'an actor, with its journal' },
  { level: 1, kind: 'step', label: 'Model call', note: 'step 1' },
  { level: 1, kind: 'step', label: 'query_metrics', note: 'a tool call' },
  { level: 1, kind: 'step', label: 'ask_log_analyst', note: 'a delegation' },
  { level: 2, kind: 'run', label: 'Log analyst run', note: 'its own journal' },
  { level: 3, kind: 'step', label: 'Model call', note: 'step 1' },
  { level: 3, kind: 'step', label: 'read_log', note: 'a tool call' },
];

const INDENT = 30;
const ROW = { run: 52, step: 40 } as const;
const GAP = 10;

/** Stacks items down the page from `top`: each one's top and height, and where the stack ends. */
function stack<T>(items: readonly T[], heightOf: (item: T) => number, top: number) {
  const placed: { item: T; y: number; h: number }[] = [];
  let y = top;
  for (const item of items) {
    const h = heightOf(item);
    placed.push({ item, y, h });
    y += h;
  }
  return { placed, end: y };
}

// The drawings are fixed, so they're laid out once, not on every render.
const TREE_LAYOUT = stack(TREE, (node) => ROW[node.kind] + GAP, 4);
const TREE_PLACED = TREE_LAYOUT.placed.map(({ item, y }) => ({
  ...item,
  x: 4 + item.level * INDENT,
  y,
  h: ROW[item.kind],
}));

export function RunTreeDiagram() {
  const placed = TREE_PLACED;
  return (
    <Diagram
      id="tree"
      title="A run tree"
      label="The triage run is an actor with a journal. Its children are a model call, a query_metrics tool call and an ask_log_analyst delegation. The delegation's child is the log analyst's run, with a journal of its own, whose children are a model call and a read_log tool call."
      height={TREE_LAYOUT.end}
      caption={
        <>
          Solid boxes are runs, each with a journal. Dashed boxes are step children: each makes one
          call and stops, and if it fails, only it restarts.
        </>
      }
    >
      {placed.map((node, i) => {
        // Each node hangs from the nearest node above it one level up.
        const parent = placed.slice(0, i).findLast((p) => p.level === node.level - 1);
        const midY = node.y + node.h / 2;
        return (
          <g key={i}>
            {parent !== undefined && (
              <path
                className="dg-link"
                d={`M${String(parent.x + 14)} ${String(parent.y + parent.h)}V${String(midY)}H${String(node.x)}`}
              />
            )}
            <rect
              className={node.kind === 'run' ? 'dg-run' : 'dg-step'}
              x={node.x}
              y={node.y}
              width={WIDTH - 8 - node.x}
              height={node.h}
              rx={node.kind === 'run' ? 6 : 4}
            />
            {node.kind === 'run' && (
              <rect className="dg-now" x={node.x + 10} y={midY - 7} width={14} height={14} rx={3} />
            )}
            <text x={node.x + (node.kind === 'run' ? 34 : 12)} y={midY + 5}>
              <tspan className="dg-label">{node.label}</tspan>
              <tspan className="dg-note" dx={8}>
                {node.note}
              </tspan>
            </text>
          </g>
        );
      })}
    </Diagram>
  );
}

// --- Ladders: a journal's events down a line, with what happens between them ---

type Rung =
  /** An event, written to the journal. `now` is the one the run has reached. */
  | { readonly kind: 'event'; readonly lines: readonly string[]; readonly now?: boolean }
  /** The process dies. */
  | { readonly kind: 'kill'; readonly lines: readonly string[] }
  /** What happens between events, in the run's memory, with nothing written. */
  | { readonly kind: 'gap'; readonly lines: readonly string[] };

const RAIL_X = 18;
const TEXT_X = 44;

function rungHeight(rung: Rung): number {
  const text = rung.lines.length * LINE;
  return rung.kind === 'event' ? Math.max(text, 22) + 18 : text + 26;
}

function Ladder({ rungs }: { rungs: readonly Rung[] }) {
  const placed = stack(rungs, rungHeight, 4).placed.map(({ item, y, h }) => ({ rung: item, y, h }));
  const events = placed.filter((p) => p.rung.kind === 'event');
  const first = events[0];
  const last = events.at(-1);
  return (
    <>
      {first !== undefined && last !== undefined && (
        <line className="dg-rail" x1={RAIL_X} x2={RAIL_X} y1={first.y + 11} y2={last.y + 11} />
      )}
      {placed.map(({ rung, y: top, h }, i) => {
        if (rung.kind === 'event') {
          return (
            <g key={i}>
              <rect
                className={rung.now === true ? 'dg-now dg-ring' : 'dg-event'}
                x={RAIL_X - 9}
                y={top + 2}
                width={18}
                height={18}
                rx={4}
              />
              <Lines x={TEXT_X} y={top + 16} lines={rung.lines} />
            </g>
          );
        }
        if (rung.kind === 'kill') {
          return (
            <g key={i}>
              <rect className="dg-kill" x={0} y={top + 4} width={WIDTH} height={h - 12} rx={4} />
              <Lines x={TEXT_X} y={top + 22} lines={rung.lines} className="dg-kill-text" />
            </g>
          );
        }
        return <Lines key={i} x={TEXT_X} y={top + 18} lines={rung.lines} className="dg-note" />;
      })}
    </>
  );
}

const height = (rungs: readonly Rung[]) => rungs.reduce((sum, r) => sum + rungHeight(r), 8);

const RECOVERY: readonly Rung[] = [
  { kind: 'event', lines: ['Run started: incident 4211'] },
  { kind: 'event', lines: ['Model replied: check the metrics'] },
  { kind: 'event', lines: ['query_metrics returned'] },
  { kind: 'event', lines: ['Model replied: ask the log analyst'] },
  { kind: 'kill', lines: ['The process is killed while the log analyst', 'is reading logs.'] },
  {
    kind: 'gap',
    lines: [
      'A new process reads the journal back. The four',
      'events fold into the run’s state: no model or',
      'tool call is made again to get there.',
    ],
  },
  {
    kind: 'event',
    now: true,
    lines: [
      'The delegation is still open, so the log',
      'analyst’s run resumes from its own journal.',
    ],
  },
];

export function RecoveryDiagram() {
  return (
    <Diagram
      id="recovery"
      title="Recovery from a kill"
      label="A triage run journals four events: started, the model's reply, query_metrics's result, and the model's reply asking the log analyst. The process is killed. A new process folds the four events back into state without calling the model or a tool, and the log analyst's run resumes from its own journal."
      height={height(RECOVERY)}
      caption={
        <>
          The journal is the run. What it had learned is written down, so recovering it costs a
          read, not a model call.
        </>
      }
    >
      <Ladder rungs={RECOVERY} />
    </Diagram>
  );
}

const APPROVAL: readonly Rung[] = [
  {
    kind: 'event',
    lines: ['Model replied: page payments', 'and, in the same write, approval requested'],
  },
  {
    kind: 'gap',
    lines: ['Waiting. Nothing holds the wait but the', 'state the journal folds to.'],
  },
  { kind: 'kill', lines: ['The process is killed while it waits.'] },
  {
    kind: 'gap',
    lines: [
      'A new process folds the journal: the call is',
      'still waiting, so the card comes back. No',
      'model call is made.',
    ],
  },
  { kind: 'event', lines: ['Approval decided: approved, by the visitor'] },
  { kind: 'event', now: true, lines: ['page_oncall returned'] },
];

export function ApprovalDiagram() {
  return (
    <Diagram
      id="approval"
      title="An approval’s wait"
      label="The model's reply and the approval request are journaled in one write. The run waits, holding nothing but state. The process is killed. A new process folds the journal, finds the call still waiting, and shows the card again with no model call. The approval is journaled, then page_oncall returns."
      height={height(APPROVAL)}
      caption={
        <>
          A wait is a fact in the journal, not a promise in memory, so it survives anything the
          journal does.
        </>
      }
    >
      <Ladder rungs={APPROVAL} />
    </Diagram>
  );
}
