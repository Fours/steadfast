// The agent's fingerprint (decision 0015): a hash of what a run's requests are built from, journaled
// in `runStarted`, so a recording knows it holds the agent its run ran with, and a reader can say
// "changed since this run". It only has to notice a change, never resist an attacker, so it's a
// small, pure, synchronous hash: 64-bit FNV-1a over canonical JSON. Web Crypto would be async, and
// the run needs the hash at once, in the command that starts it.

import type { Agent } from '../agent.js';
import type { JsonValue } from '../json.js';

const OFFSET = 0xcbf29ce484222325n;
const PRIME = 0x100000001b3n;
const MASK = 0xffffffffffffffffn;

/** Agents are frozen, so each one's hash is worked out once. */
const hashes = new WeakMap<Agent, string>();

/**
 * The fingerprint of what `agent`'s model calls are built from: its model's name, its system
 * prompt, and each tool's name, description and input schema, in order. A tool's body, its other
 * settings and the budget aren't in it, since the model never sees them. 16 hex digits.
 */
export function agentHash(agent: Agent): string {
  let hash = hashes.get(agent);
  if (hash === undefined) {
    hash = fnv1a64(
      canonicalJson({
        model: agent.model.name,
        system: agent.system,
        tools: agent.tools.map((t) => ({
          name: t.name,
          description: t.description,
          input: t.input,
        })),
      }),
    );
    hashes.set(agent, hash);
  }
  return hash;
}

/** JSON with every object's keys sorted, so the same value always gives the same text. */
export function canonicalJson(value: JsonValue): string {
  if (typeof value !== 'object' || value === null) return JSON.stringify(value);
  // Array.isArray doesn't narrow a readonly array, so the object's case is told apart by hand.
  if (Array.isArray(value))
    return `[${(value as readonly JsonValue[]).map(canonicalJson).join(',')}]`;
  const object = value as { readonly [key: string]: JsonValue | undefined };
  const entries = Object.keys(object)
    .sort()
    .flatMap((k) => {
      const v = object[k];
      return v === undefined ? [] : [`${JSON.stringify(k)}:${canonicalJson(v)}`];
    });
  return `{${entries.join(',')}}`;
}

/** 64-bit FNV-1a over the text's UTF-8 bytes, as 16 hex digits. */
export function fnv1a64(text: string): string {
  let hash = OFFSET;
  for (const byte of utf8(text)) {
    hash ^= BigInt(byte);
    hash = (hash * PRIME) & MASK;
  }
  return hash.toString(16).padStart(16, '0');
}

/**
 * The text's UTF-8 bytes. By hand, since TextEncoder isn't in every runtime's language, and a lone
 * surrogate is encoded as itself rather than replaced, so no two strings share bytes.
 */
function* utf8(text: string): Generator<number> {
  for (const char of text) {
    // A string's iterator yields whole code points, so each has one.
    const c = char.codePointAt(0) ?? 0;
    if (c < 0x80) yield c;
    else if (c < 0x800) yield* [0xc0 | (c >> 6), 0x80 | (c & 0x3f)];
    else if (c < 0x10000) yield* [0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f)];
    else {
      yield* [
        0xf0 | (c >> 18),
        0x80 | ((c >> 12) & 0x3f),
        0x80 | ((c >> 6) & 0x3f),
        0x80 | (c & 0x3f),
      ];
    }
  }
}
