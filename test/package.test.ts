// T5's API review, milestone 3: each entry point exports exactly these names, as npm users see
// them in dist/. A name added to or dropped from the public API fails here, so every change to it
// is a decision. Nothing was removed in the review: see the milestone 3 spec's notes from T5.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { ENTRY_POINTS as LISTED, type EntryPoint } from '../scripts/entry-points.ts';
import { exportsOf, program, root } from './helpers/exports.js';

const MAIN_VALUES = [
  'APPROVAL_TAG',
  'RUN_TAG',
  'ModelError',
  'RetryableToolError',
  'agent',
  'delegate',
  'foldRun',
  'readRun',
  'startRun',
  'tool',
];
const MAIN_TYPES = [
  'Agent',
  'AgentOptions',
  'Approval',
  'ApprovalCheck',
  'ApprovalCheckResult',
  'Budget',
  'CancelReply',
  'CheckedBudget',
  'ContextOptions',
  'DecideReply',
  'Decision',
  'DelegateOptions',
  'JsonSchemaObject',
  'JsonValue',
  'Model',
  'ModelCallOptions',
  'ModelErrorOptions',
  'ModelRequest',
  'ModelResponse',
  'Outcome',
  'Pending',
  'PendingApproval',
  'ReadRunOptions',
  'RunEvent',
  'RunFold',
  'RunHandle',
  'RunLimits',
  'RunMsg',
  'RunOptions',
  'RunProgress',
  'RunReport',
  'RunState',
  'RunStatus',
  'RunTimeline',
  'Start',
  'StartReply',
  'StartRunOptions',
  'StepError',
  'StepTarget',
  'StopReason',
  'SubRun',
  'TimelineApproval',
  'TimelineAttempt',
  'TimelineCompaction',
  'TimelineEvent',
  'TimelineStep',
  'TimelineSubRun',
  'TimelineToolCall',
  'Tool',
  'ToolCall',
  'ToolContext',
  'ToolDef',
  'ToolResult',
  'ToolSpec',
  'Turn',
  'Usage',
  'Watch',
  // What the run's children tell it. Internal, but RunMsg names them, so they're public to keep
  // the run's message type complete.
  'AttemptFailed',
  'ModelCallReport',
  'ModelFailed',
  'ModelReplied',
  'ToolCallReport',
  'ToolReturned',
];
const TESTKIT_VALUES = [
  'badRequest',
  'callTool',
  'callTools',
  'faultyModel',
  'overloaded',
  'pause',
  'rateLimited',
  'say',
  'scriptedModel',
  'timedOut',
];
const TESTKIT_TYPES = [
  'CallToolOptions',
  'CallToolsOptions',
  'Fault',
  'ResponseOptions',
  'ScriptEntry',
  'ScriptedModel',
  'ScriptedModelOptions',
  'ScriptedToolCall',
];
const ANTHROPIC_VALUES = ['anthropicModel'];
const ANTHROPIC_TYPES = [
  'AnthropicClient',
  'AnthropicCompaction',
  'AnthropicContextManagement',
  'AnthropicCreateParams',
  'AnthropicEffort',
  'AnthropicMessage',
  'AnthropicMessageParam',
  'AnthropicMessageStream',
  'AnthropicModelOptions',
  'AnthropicRequestOptions',
  'AnthropicServerTool',
  'AnthropicThinking',
  'AnthropicToolResultClearing',
];
const OPENAI_VALUES = ['openaiModel'];
const OPENAI_TYPES = [
  'OpenAIClient',
  'OpenAICompaction',
  'OpenAIContextManagement',
  'OpenAICreateParams',
  'OpenAIEffort',
  'OpenAIEventStream',
  'OpenAIModelOptions',
  'OpenAIRequestOptions',
  'OpenAIResponse',
  'OpenAIStreamEvent',
];

// Milestone 4's /evals. T7's review before 0.2.0 removed nothing. The evals page uses
// recordedAgents and INVARIANTS by name. agentHash tells a reader whether an agent changed since
// a recording's run, and STEP_FAULTS lists the kinds rehearseRun's `faults.steps` takes.
// Milestone 5's T5 added CLUSTER_INVARIANTS, the names of a cluster's invariants beside them.
const EVALS_VALUES = [
  'CLUSTER_INVARIANTS',
  'INVARIANTS',
  'STEP_FAULTS',
  'agentHash',
  'compare',
  'evaluate',
  'foldRecording',
  'record',
  'recordedAgents',
  'rehearseRun',
  'replay',
  'report',
];
const EVALS_TYPES = [
  'AgentEnv',
  'AgentRunInvariant',
  'AgentSpec',
  'ApprovalAnswer',
  'ApprovalAsked',
  'CaseOutcome',
  'CaseRehearsal',
  'CaseResult',
  'ClusterInvariant',
  'Comparison',
  'Divergence',
  'Ending',
  'EvalCase',
  'EvalConfig',
  'EvalRehearsal',
  'EvalResults',
  'EvaluateOptions',
  'Interval',
  'LiveEvalOptions',
  'MetricDifference',
  'RecordOptions',
  'RecordedContext',
  'RecordedRun',
  'RecordedTool',
  'Recording',
  'Regression',
  'RehearsalFailure',
  'RehearsalFaults',
  'RehearseRunOptions',
  'ReplayAssumption',
  'ReplayEvalOptions',
  'ReplayOptions',
  'ReplayResult',
  'ReplayStep',
  'Scores',
  'StepFault',
];

// Milestone 5's /cluster: an agent's runs as sharded entities, and from T3, the handle.
const CLUSTER_VALUES = ['RunConflictError', 'shardRuns'];
const CLUSTER_TYPES = [
  'ClusterFollowOptions',
  'ClusterRunHandle',
  'ClusterStartOptions',
  'ShardRunsOptions',
  'ShardedRuns',
];

// Each entry point's short name here, by its subpath. Where each one's declarations are, and what
// it's called, come from scripts/entry-points.ts, the list the API reports are built from (0026).
const SUBPATHS = {
  main: '.',
  testkit: './testkit',
  anthropic: './anthropic',
  openai: './openai',
  evals: './evals',
  cluster: './cluster',
} as const;

function listed(subpath: string): EntryPoint {
  const found = LISTED.find((e) => e.subpath === subpath);
  if (found === undefined) throw new Error(`${subpath} isn't in scripts/entry-points.ts`);
  return found;
}

const ENTRY_POINTS = Object.fromEntries(
  Object.entries(SUBPATHS).map(([name, subpath]) => {
    const entry = listed(subpath);
    return [name, { specifier: entry.specifier, dts: entry.types }];
  }),
) as Record<keyof typeof SUBPATHS, { specifier: string; dts: string }>;
type Entry = keyof typeof SUBPATHS;
const ENTRIES = Object.keys(ENTRY_POINTS) as Entry[];

const EXPECTED: Record<Entry, { values: string[]; types: string[] }> = {
  main: { values: MAIN_VALUES, types: MAIN_TYPES },
  testkit: { values: TESTKIT_VALUES, types: TESTKIT_TYPES },
  anthropic: { values: ANTHROPIC_VALUES, types: ANTHROPIC_TYPES },
  openai: { values: OPENAI_VALUES, types: OPENAI_TYPES },
  evals: { values: EVALS_VALUES, types: EVALS_TYPES },
  cluster: { values: CLUSTER_VALUES, types: CLUSTER_TYPES },
};

const sorted = (names: Iterable<string>) => [...names].sort((a, b) => a.localeCompare(b));

/** Runs `script` as an ES module in a separate Node process, from the repo, and parses its output. */
function node(script: string): unknown {
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: root,
    encoding: 'utf8',
  });
  return JSON.parse(out);
}

/**
 * Every module URL Node resolves while it imports `specifier`, in a separate process, so a lazy
 * or conditional import counts only if it actually runs.
 */
function loadedBy(specifier: string): string[] {
  return node(`
    import { registerHooks } from 'node:module';
    const seen = [];
    registerHooks({
      resolve(spec, context, next) {
        const result = next(spec, context);
        seen.push(result.url);
        return result;
      },
    });
    await import(${JSON.stringify(specifier)});
    console.log(JSON.stringify(seen));
  `) as string[];
}

describe('the export lists', () => {
  it('cover exactly the entry points the API reports are built from', () => {
    expect(sorted(Object.values(SUBPATHS))).toEqual(sorted(LISTED.map((e) => e.subpath)));
  });
});

/**
 * The names each entry point has gained since 1.0.0, by the version that adds them. A minor
 * version only adds names (decision 0028), so 1.0's lists are today's without these.
 */
const ADDED_SINCE_1_0: Readonly<Partial<Record<string, readonly string[]>>> = {
  // 1.1: compaction (decision 0031), its replay (0034), and the adapters' own (0032).
  '.': ['ContextOptions', 'TimelineCompaction'],
  './evals': ['RecordedContext'],
  './anthropic': [
    'AnthropicCompaction',
    'AnthropicContextManagement',
    'AnthropicToolResultClearing',
  ],
  './openai': ['OpenAICompaction', 'OpenAIContextManagement'],
};

describe('the record of what 1.0 promises', () => {
  // 0028's review table: one row per entry point, with the number of names its list had at 1.0,
  // so the record can't fall behind the lists 1.0 promises, and every name added since is listed
  // above.
  it('names every entry point with as many names as its list had at 1.0', () => {
    const record = readFileSync(`${root}docs/decisions/0028-what-1-0-promises.md`, 'utf8');
    const rows = [...record.matchAll(/^\| `([./a-z]+)` \| (\d+) \|/gm)].map((m) => [
      m[1] === '.' ? '.' : `.${String(m[1])}`,
      Number(m[2]),
    ]);
    const expected = ENTRIES.map((entry) => {
      const names = [...EXPECTED[entry].values, ...EXPECTED[entry].types];
      const added = ADDED_SINCE_1_0[SUBPATHS[entry]] ?? [];
      for (const name of added) expect(names).toContain(name);
      return [SUBPATHS[entry], names.length - added.length];
    });
    expect(rows).toEqual(expected);
  });
});

describe('the built package', () => {
  beforeAll(() => {
    execFileSync('npm', ['run', 'build'], { cwd: root, stdio: 'pipe' });
  }, 60_000);

  it('loads every entry point by name, with exactly the review’s runtime exports', () => {
    // A separate Node process resolves the package through its own exports map, as a user would.
    const imports = ENTRIES.map(
      (entry) =>
        `${entry}: Object.keys(await import(${JSON.stringify(ENTRY_POINTS[entry].specifier)})),`,
    );
    const loaded = node(`console.log(JSON.stringify({ ${imports.join('\n')} }));`) as Record<
      Entry,
      string[]
    >;
    for (const entry of ENTRIES) {
      expect(sorted(loaded[entry]), entry).toEqual(sorted(EXPECTED[entry].values));
    }
  });

  it('declares exactly the review’s names, types included', () => {
    const files = ENTRIES.map((entry) => `${root}${ENTRY_POINTS[entry].dts}`);
    const prog = program(files);
    for (const [i, entry] of ENTRIES.entries()) {
      const file = files[i] ?? '';
      expect(sorted(exportsOf(prog, file).keys()), entry).toEqual(
        sorted([...EXPECTED[entry].values, ...EXPECTED[entry].types]),
      );
    }
  });

  it('loads no Node built-in, no provider SDK, and nothing outside dist/ but Troupe', () => {
    for (const entry of ENTRIES) {
      const urls = loadedBy(ENTRY_POINTS[entry].specifier);
      const outside = urls.filter(
        (url) =>
          !url.startsWith(`file://${root}dist/`) &&
          !url.startsWith(`file://${root}node_modules/@kylewillett/troupe/dist/`),
      );
      expect(outside, entry).toEqual([]);
    }
  });

  it('loads Troupe’s Rehearsal only from /evals', () => {
    const rehearsal = (urls: string[]) =>
      urls.filter((url) => url.includes('/node_modules/@kylewillett/troupe/dist/rehearsal/'));
    for (const entry of ENTRIES.filter((e) => e !== 'evals')) {
      expect(rehearsal(loadedBy(ENTRY_POINTS[entry].specifier)), entry).toEqual([]);
    }
    // So the check above looks where Rehearsal really is.
    expect(rehearsal(loadedBy(ENTRY_POINTS.evals.specifier))).not.toEqual([]);
  });

  it('loads Troupe’s cluster code only through /evals’ Rehearsal', () => {
    // The main entry, /testkit and the adapters host runs on one system, so a single-node user
    // never loads remoting or sharding (the milestone 5 spec's "Runs on one node don't change").
    // /cluster takes the caller's Cluster, from Troupe's own /cluster, so it needs only Troupe's
    // types, and a user who loads it loads Troupe's cluster code once, from Troupe.
    const cluster = (urls: string[]) =>
      urls.filter((url) => url.includes('/node_modules/@kylewillett/troupe/dist/cluster/'));
    for (const entry of ['main', 'testkit', 'anthropic', 'openai', 'cluster'] as const) {
      expect(cluster(loadedBy(ENTRY_POINTS[entry].specifier)), entry).toEqual([]);
    }
    // So the check above looks where Troupe's cluster code really is.
    expect(cluster(loadedBy(ENTRY_POINTS.evals.specifier))).not.toEqual([]);
  });

  it('loads an adapter only from its own entry point', () => {
    const adapters = (urls: string[]) =>
      urls.filter((url) => /\/dist\/(anthropic|openai)\//.test(url));
    expect(adapters(loadedBy(ENTRY_POINTS.main.specifier))).toEqual([]);
    expect(adapters(loadedBy(ENTRY_POINTS.testkit.specifier))).toEqual([]);
    expect(adapters(loadedBy(ENTRY_POINTS.evals.specifier))).toEqual([]);
    expect(adapters(loadedBy(ENTRY_POINTS.cluster.specifier))).toEqual([]);
    expect(
      adapters(loadedBy(ENTRY_POINTS.anthropic.specifier)).every((u) => u.includes('/anthropic/')),
    ).toBe(true);
    expect(
      adapters(loadedBy(ENTRY_POINTS.openai.specifier)).every((u) => u.includes('/openai/')),
    ).toBe(true);
  });
});
