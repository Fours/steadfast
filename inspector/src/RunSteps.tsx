// The selected run's steps, newest last: each model call with its failed attempts, its streamed
// preview while it's live, and its answer, then each tool call it asked for. A compaction sits
// before the step it came before, with its summary. What the model was asked, and the response as
// the provider sent it, are folded, one click away. When the run is scrubbed back, the step, call
// or compaction the event changed is marked, and a compaction's summary opens.

import type {
  JsonValue,
  ModelRequest,
  TimelineCompaction,
  TimelineToolCall,
  ToolResult,
  Turn,
} from '@kylewillett/steadfast';
import type { SelectedView } from './store/store.ts';
import type { RunView, StepView } from './store/view.ts';
import { changeOf, STOP_WORDS, statusOf, timeOf, tokensOf, type Change } from './words.ts';

/** What the steps show, and what they tell the page. */
export interface RunStepsProps {
  readonly selected: SelectedView | undefined;
  /** Every run, to name a delegation's sub-run. */
  readonly runs: readonly RunView[];
  /** Called with a sub-run's id, from its delegation's link. */
  readonly onSelect: (runId: string) => void;
  /** A run's name for people. Default: its agent's name. */
  readonly nameOf?: (run: RunView) => string;
}

const json = (value: JsonValue): string => JSON.stringify(value, null, 2);

/** The selected run, step by step. */
export function RunSteps({ selected, runs, onSelect, nameOf = (r) => r.agent }: RunStepsProps) {
  if (selected === undefined) {
    return <p className="rv-quiet">Pick a run to see its steps.</p>;
  }
  const { run } = selected;
  if (run === undefined) {
    return <p className="rv-quiet">Reading {selected.runId} from its journal…</p>;
  }
  const change = selected.at === undefined ? undefined : changeOf(selected.at.event, run.steps);
  const answered = run.steps.filter((s) => s.response !== undefined).length;
  const live = run.activity !== 'finished' && selected.seq === undefined;
  return (
    <div className="rv-steps">
      <p className="rv-run-line">
        <strong>{nameOf(run)}</strong>: {statusOf(run)}. {answered}{' '}
        {answered === 1 ? 'step' : 'steps'} answered, {tokensOf(run.state.usage)} of its own.
      </p>
      {selected.seq !== undefined && (
        <p className="rv-asof" role="note">
          As it was after event {selected.seq}
          {change === undefined ? '' : `: ${change.words}`}. The marked part is what it changed.
        </p>
      )}
      {run.error !== undefined && (
        <p className="rv-error">Reading the journal failed: {run.error}</p>
      )}
      {run.newer !== undefined && <p className="rv-error">{run.newer}</p>}
      {run.steps.length === 0 && run.compactions.length === 0 ? (
        <p className="rv-quiet">No steps yet.</p>
      ) : (
        <ol className="rv-step-list" aria-label="Steps">
          {items(run).map((item) =>
            item.kind === 'compaction' ? (
              <Compaction
                key={`compaction ${String(item.compaction.step)}`}
                compaction={item.compaction}
                changed={change?.compaction === true && change.step === item.compaction.step}
                live={live}
              />
            ) : (
              <Step
                key={item.step.step}
                step={item.step}
                change={
                  change?.compaction !== true && change?.step === item.step.step
                    ? change
                    : undefined
                }
                live={live}
                runs={runs}
                onSelect={onSelect}
                nameOf={nameOf}
              />
            ),
          )}
        </ol>
      )}
      {run.state.phase === 'finished' && run.state.text !== undefined && (
        <p className="rv-final">
          <strong>Its answer:</strong> {run.state.text}
        </p>
      )}
    </div>
  );
}

type Item =
  | { readonly kind: 'step'; readonly step: StepView }
  | { readonly kind: 'compaction'; readonly compaction: TimelineCompaction };

/** The run's steps, each compaction just before the step it came before. */
function items(run: RunView): Item[] {
  const out: Item[] = [];
  const compactions = [...run.compactions];
  for (const step of run.steps) {
    while (compactions[0] !== undefined && compactions[0].step <= step.step) {
      out.push({ kind: 'compaction', compaction: compactions[0] });
      compactions.shift();
    }
    out.push({ kind: 'step', step });
  }
  // One in flight comes after every step: the step it's before hasn't started.
  for (const compaction of compactions) out.push({ kind: 'compaction', compaction });
  return out;
}

interface CompactionProps {
  readonly compaction: TimelineCompaction;
  /** Whether the scrubbed-to event is this compaction's. Its summary opens. */
  readonly changed: boolean;
  readonly live: boolean;
}

function Compaction({ compaction, changed, live }: CompactionProps) {
  const { step, summary, replaced, response } = compaction;
  const label = `Compaction before step ${String(step)}`;
  return (
    <li className="rv-step rv-compaction" aria-label={label}>
      <h3 className="rv-step-title">Compacted before step {step}</h3>
      <section className="rv-call" data-changed={changed ? '' : undefined}>
        {compaction.attempts.map((attempt, i) => (
          <p key={attempt.seq} className="rv-attempt">
            Attempt {i + 1} at the summary failed: {attempt.error.message}. It waits, then asks
            again.
          </p>
        ))}
        {summary === undefined || response === undefined ? (
          <p className="rv-quiet">
            {live
              ? 'Summarizing the work so far…'
              : 'The run stopped before the summary was written down.'}
          </p>
        ) : (
          <>
            <p className="rv-text">
              The transcript grew past the agent's <code>compactAt</code>, so the model summarized
              it. The summary replaced {replaced} {replaced === 1 ? 'turn' : 'turns'}, and nothing
              before it is sent again.
            </p>
            <p className="rv-meta">
              Model {response.model}, {tokensOf(response.usage)}.
            </p>
            {/* Keyed by `changed`, so scrubbing to the compaction opens its summary afresh. */}
            <details key={changed ? 'open' : 'shut'} className="rv-more" open={changed}>
              <summary>The summary</summary>
              <p className="rv-summary">{summary}</p>
            </details>
          </>
        )}
        <details className="rv-more">
          <summary>What the model was asked</summary>
          <RequestBody request={compaction.request} />
        </details>
        {response !== undefined && (
          <details className="rv-more">
            <summary>The response as the provider sent it</summary>
            <pre>{json(response.raw)}</pre>
          </details>
        )}
      </section>
    </li>
  );
}

interface StepProps {
  readonly step: StepView;
  /** What the scrubbed-to event changed in this step. */
  readonly change: Change | undefined;
  readonly live: boolean;
  readonly runs: readonly RunView[];
  readonly onSelect: (runId: string) => void;
  readonly nameOf: (run: RunView) => string;
}

function Step({ step, change, live, runs, onSelect, nameOf }: StepProps) {
  const { response } = step;
  const modelChanged = change !== undefined && change.callId === undefined;
  return (
    <li className="rv-step" aria-label={`Step ${String(step.step)}`}>
      <h3 className="rv-step-title">Step {step.step}</h3>
      <section
        className="rv-call"
        data-changed={modelChanged ? '' : undefined}
        aria-label={`Step ${String(step.step)}'s model call`}
      >
        {step.attempts.map((attempt, i) => (
          <p key={attempt.seq} className="rv-attempt">
            Attempt {i + 1} failed: {attempt.error.message}. It waits, then tries again. Backstage
            shows the wait.
          </p>
        ))}
        {response === undefined ? (
          step.preview !== undefined ? (
            <p className="rv-preview" aria-live="off">
              <span className="rv-label">Writing:</span> {step.preview.text}
              <span className="rv-caret" aria-hidden="true" />
            </p>
          ) : (
            <p className="rv-quiet">
              {live ? 'Waiting for the model…' : 'The model never answered.'}
            </p>
          )
        ) : (
          <>
            {response.text !== '' && <p className="rv-text">{response.text}</p>}
            <p className="rv-meta">
              It stopped because {STOP_WORDS[response.stop]}. Model {response.model},{' '}
              {tokensOf(response.usage)}.
            </p>
          </>
        )}
        <details className="rv-more">
          <summary>What the model was asked</summary>
          <Request step={step} />
        </details>
        {response !== undefined && (
          <details className="rv-more">
            <summary>The response as the provider sent it</summary>
            <pre>{json(response.raw)}</pre>
          </details>
        )}
      </section>
      {step.tools.length > 0 && (
        <ul className="rv-tools" aria-label={`Step ${String(step.step)}'s tool calls`}>
          {step.tools.map((call) => (
            <ToolCall
              key={call.callId}
              call={call}
              changed={change?.callId === call.callId}
              runs={runs}
              onSelect={onSelect}
              nameOf={nameOf}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

function Request({ step }: { readonly step: StepView }) {
  return <RequestBody request={step.request} />;
}

function RequestBody({ request }: { readonly request: ModelRequest }) {
  return (
    <div className="rv-request">
      <p className="rv-quiet">
        The system prompt and tools are the agent's as it is now, which may not be what this run was
        given.
      </p>
      <h4>System prompt</h4>
      <pre>{request.system}</pre>
      <h4>Transcript</h4>
      <ol className="rv-transcript">
        {request.transcript.map((turn, i) => (
          <li key={i}>
            <TurnText turn={turn} />
          </li>
        ))}
      </ol>
      <h4>Tools</h4>
      <p>{request.tools.length === 0 ? 'None.' : request.tools.map((t) => t.name).join(', ')}</p>
    </div>
  );
}

function TurnText({ turn }: { readonly turn: Turn }) {
  switch (turn.role) {
    case 'user':
      return (
        <>
          <span className="rv-label">Asked:</span> {turn.text}
        </>
      );
    case 'assistant': {
      const calls = turn.response.toolCalls.map((c) => c.name).join(', ');
      return (
        <>
          <span className="rv-label">The model:</span> {turn.response.text}
          {calls === '' ? '' : ` (called ${calls})`}
        </>
      );
    }
    case 'toolResults':
      return (
        <>
          <span className="rv-label">Tool results:</span>{' '}
          {turn.results.map((r) => `${r.callId} ${resultLine(r.result)}`).join('; ')}
        </>
      );
  }
}

function resultLine(result: ToolResult): string {
  if (result.ok) return `returned ${JSON.stringify(result.output)}`;
  return result.interrupted === true ? 'may or may not have run' : `failed: ${result.error}`;
}

interface ToolCallProps {
  readonly call: TimelineToolCall;
  readonly changed: boolean;
  readonly runs: readonly RunView[];
  readonly onSelect: (runId: string) => void;
  readonly nameOf: (run: RunView) => string;
}

function ToolCall({ call, changed, runs, onSelect, nameOf }: ToolCallProps) {
  const sub =
    call.subRun === undefined ? undefined : runs.find((r) => r.runId === call.subRun?.runId);
  return (
    <li className="rv-tool" data-changed={changed ? '' : undefined} aria-label={call.name}>
      <p>
        <code>{call.name}</code> <span className="rv-input">{JSON.stringify(call.input)}</span>
      </p>
      {call.approval !== undefined && <ApprovalLine call={call} />}
      {call.attempts.map((attempt, i) => (
        <p key={attempt.seq} className="rv-attempt">
          Attempt {i + 1} failed: {attempt.error.message}. Its child restarts, with backoff.
        </p>
      ))}
      <ResultLine call={call} />
      {call.subRun !== undefined && (
        <button
          type="button"
          className="rv-link"
          onClick={() => {
            if (call.subRun !== undefined) onSelect(call.subRun.runId);
          }}
        >
          Open {sub === undefined ? call.subRun.agent : nameOf(sub)}'s run
        </button>
      )}
    </li>
  );
}

function ApprovalLine({ call }: { readonly call: TimelineToolCall }) {
  const { approval } = call;
  if (approval === undefined) return null;
  const asked = `Needs a person's approval, asked at ${timeOf(approval.requestedAt)}`;
  const { decision } = approval;
  if (decision === undefined) {
    return (
      <p className="rv-approval" data-waiting="">
        {asked}. Still waiting.
      </p>
    );
  }
  if (decision.timedOut === true) {
    return (
      <p className="rv-approval">
        {asked}. Nobody decided in time, at {timeOf(decision.decidedAt)}.
      </p>
    );
  }
  return (
    <p className="rv-approval">
      {asked}. {decision.approved ? 'Approved' : 'Denied'} by {decision.by} at{' '}
      {timeOf(decision.decidedAt)}
      {decision.note === undefined ? '.' : `: “${decision.note}”`}
    </p>
  );
}

function ResultLine({ call }: { readonly call: TimelineToolCall }) {
  const { result } = call;
  if (result === undefined) {
    const waiting = call.approval !== undefined && call.approval.decision === undefined;
    return waiting ? null : <p className="rv-quiet">Running…</p>;
  }
  if (result.ok) {
    return (
      <details className="rv-more">
        <summary>Returned</summary>
        <pre>{json(result.output)}</pre>
      </details>
    );
  }
  if (result.interrupted === true) {
    return (
      <p className="rv-unknown">
        May or may not have run: the process stopped while it was running, so it isn't run again,
        and the model is told.
      </p>
    );
  }
  return <p className="rv-failed">Failed: {result.error}</p>;
}
