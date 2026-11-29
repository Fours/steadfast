// Milestone 4, T2: the agent's fingerprint changes with what the model is asked, and only that.

import { inMemoryPersistence } from '@kylewillett/troupe/persistence';
import { describe, expect, it } from 'vitest';
import { agentHash } from '../../src/evals/index.ts';
import { agent, tool, type AgentOptions, type JsonSchemaObject } from '../../src/index.ts';
import { canonicalJson, fnv1a64 } from '../../src/run/fingerprint.ts';
import { scriptedModel } from '../../src/testkit/index.ts';

const persistence = inMemoryPersistence({ clock: () => 0 });
const SCHEMA: JsonSchemaObject = {
  type: 'object',
  properties: { service: { type: 'string' } },
  required: ['service'],
};

interface ToolParts {
  name?: string;
  description?: string;
  input?: JsonSchemaObject;
  idempotent?: boolean;
  timeoutMs?: number;
  output?: string;
}

const makeTool = (parts: ToolParts = {}) =>
  tool({
    name: parts.name ?? 'read_log',
    description: parts.description ?? 'Reads a service log.',
    input: parts.input ?? SCHEMA,
    idempotent: parts.idempotent ?? true,
    timeoutMs: parts.timeoutMs ?? 5_000,
    run: () => Promise.resolve(parts.output ?? 'the log'),
  });

const metrics = tool({
  name: 'query_metrics',
  description: 'Queries a metric.',
  input: { type: 'object' },
  run: () => Promise.resolve(0),
});

function hashOf(options: Partial<AgentOptions> = {}): string {
  return agentHash(
    agent({
      name: 'triage',
      model: scriptedModel([], { name: 'scripted' }),
      system: 'You triage production incidents.',
      tools: [makeTool(), metrics],
      budget: { maxSteps: 20 },
      persistence,
      ...options,
    }),
  );
}

describe('agentHash', () => {
  const base = hashOf();

  it('is 16 hex digits, and the same for the same agent', () => {
    expect(base).toMatch(/^[0-9a-f]{16}$/);
    expect(hashOf()).toBe(base);
  });

  it.each([
    ['the system prompt', { system: 'You triage incidents.' }],
    ['a tool’s name', { tools: [makeTool({ name: 'read_logs' }), metrics] }],
    ['a tool’s description', { tools: [makeTool({ description: 'Reads a log.' }), metrics] }],
    ['a tool’s schema', { tools: [makeTool({ input: { ...SCHEMA, required: [] } }), metrics] }],
    ['the tools’ order', { tools: [metrics, makeTool()] }],
    ['a tool added', { tools: [makeTool()] }],
    ['the model’s name', { model: scriptedModel([], { name: 'anthropic:claude-haiku-5-5' }) }],
  ] satisfies [string, Partial<AgentOptions>][])('changes with %s', (_what, options) => {
    expect(hashOf(options)).not.toBe(base);
  });

  it.each([
    ['a tool’s body', { tools: [makeTool({ output: 'another log' }), metrics] }],
    ['a tool’s idempotence', { tools: [makeTool({ idempotent: false }), metrics] }],
    ['a tool’s timeout', { tools: [makeTool({ timeoutMs: 9_000 }), metrics] }],
    ['the budget', { budget: { maxSteps: 5, maxTokens: 1_000, deadlineMs: 60_000 } }],
    ['the agent’s clock', { clock: () => 7 }],
    ['the schema’s key order', { tools: [makeTool({ input: reversed(SCHEMA) }), metrics] }],
  ] satisfies [string, Partial<AgentOptions>][])('stays the same with %s', (_what, options) => {
    expect(hashOf(options)).toBe(base);
  });
});

/** The same schema with its keys in the other order. */
function reversed(schema: JsonSchemaObject): JsonSchemaObject {
  return Object.fromEntries(Object.entries(schema).reverse()) as JsonSchemaObject;
}

describe('the hash’s parts', () => {
  it('FNV-1a 64 matches its published test vectors', () => {
    expect(fnv1a64('')).toBe('cbf29ce484222325');
    expect(fnv1a64('a')).toBe('af63dc4c8601ec8c');
    expect(fnv1a64('foobar')).toBe('85944171f73967e8');
  });

  it('hashes UTF-8 bytes, so text past ASCII is hashed as other runtimes would', () => {
    // é is 2 bytes, € is 3 and 🚨 is 4, each a code point of its own.
    expect(fnv1a64('é€🚨')).toBe(fnv1a64('é€\u{1f6a8}'));
    expect(new Set(['é', '€', '🚨', 'e'].map(fnv1a64)).size).toBe(4);
  });

  it('canonical JSON sorts keys at every depth and keeps arrays in order', () => {
    expect(canonicalJson({ b: [2, { d: 1, c: null }], a: 'x' })).toBe(
      '{"a":"x","b":[2,{"c":null,"d":1}]}',
    );
    expect(canonicalJson({ a: undefined, b: true } as never)).toBe('{"b":true}');
  });
});
