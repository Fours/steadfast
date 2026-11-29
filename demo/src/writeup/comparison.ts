// The comparison with other durable-agent projects (milestone 3, T6). The roadmap's table, written
// in November 2026, checked row by row against each project's own current docs before it went
// public, with a link to the page that backs each row. The README carries the same table, and
// test/demo/comparison.test.ts checks the two match. Check them again before changing either:
// this space moves quickly.

/** One project, and how Steadfast differs from it. */
export interface ComparisonRow {
  /** The project, as its docs name it. */
  readonly project: string;
  /** What it is, in a few words. */
  readonly what: string;
  /** How Steadfast differs, said fairly. */
  readonly differs: string;
  /** The project's own docs page that backs the row. */
  readonly link: string;
  /** When the row was last checked against that page, as YYYY-MM-DD. */
  readonly checked: string;
}

/** When the table as a whole was last checked. */
export const CHECKED = '2026-11-28';

export const COMPARISON: readonly ComparisonRow[] = [
  {
    project: 'Vercel Workflow SDK',
    what: 'Durable, retryable steps for TypeScript, with WorkflowAgent for AI SDK agents',
    differs:
      'Steps in a workflow, not a supervision tree. Runs on Vercel, or on a self-hosted World such as Postgres',
    link: 'https://workflow-sdk.dev/docs/ai',
    checked: CHECKED,
  },
  {
    project: 'Cloudflare Agents and Workflows',
    what: 'Durable agents on Workers and Durable Objects',
    differs: 'Runs on Cloudflare’s platform',
    link: 'https://developers.cloudflare.com/workflows/get-started/durable-agents/',
    checked: CHECKED,
  },
  {
    project: 'Temporal',
    what: 'Durable execution, with integrations for agent SDKs',
    differs:
      'A general workflow engine, not an agent runtime. Needs a Temporal Service, self-hosted or Temporal Cloud',
    link: 'https://docs.temporal.io/ai',
    checked: CHECKED,
  },
  {
    project: 'DBOS',
    what: 'Durable execution as a library on Postgres, with an AI SDK integration',
    differs:
      'The closest in spirit. Workflows and steps rather than actors, on Postgres only in TypeScript. Its dashboard, Conductor, is a paid service',
    link: 'https://docs.dbos.dev/integrations/vercel-ai',
    checked: CHECKED,
  },
  {
    project: 'Orkes Conductor Agents (formerly Agentspan)',
    what: 'Open-source durable agent runtime',
    differs: 'Compiles agents into workflows on the Conductor engine, which you run or Orkes hosts',
    link: 'https://docs.conductor-oss.org/quickstart/first-agent.html',
    checked: CHECKED,
  },
  {
    project: 'Dapr Agents, Diagrid Catalyst',
    what: 'Durable agents on Dapr Workflows: Dapr Agents in Python, and Catalyst for other frameworks',
    differs:
      'Built on the Dapr runtime: run its sidecar yourself, or use Diagrid’s hosted Catalyst',
    link: 'https://docs.dapr.io/developing-ai/dapr-agents/dapr-agents-introduction/',
    checked: CHECKED,
  },
  {
    project: 'LangGraph JS, Mastra',
    what: 'Agent frameworks with checkpoints and resume',
    differs:
      'Frameworks first, durability second: retries per step but no supervision tree, and replay calls the model again',
    link: 'https://docs.langchain.com/oss/javascript/langgraph/checkpointers',
    checked: CHECKED,
  },
];
