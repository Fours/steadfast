// Milestone 6, T5: lint holds every function in src/ to a complexity of 15, as Troupe's does, and
// leaves the demo, the scripts and the examples, which don't ship, as they are.

import { ESLint, Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';
import { root } from './helpers/exports.ts';

const eslint = new ESLint({ cwd: root });

/** The rules ESLint's config sets for `file`. */
async function rulesFor(file: string): Promise<Record<string, unknown>> {
  const config = (await eslint.calculateConfigForFile(file)) as {
    rules?: Record<string, unknown>;
  };
  return config.rules ?? {};
}

describe('lint config', () => {
  it('holds every function in src/ to a complexity of 15, and nothing outside it', async () => {
    // A file in each part of the package.
    for (const file of [
      'src/agent.ts',
      'src/run/actor.ts',
      'src/run/state.ts',
      'src/anthropic/model.ts',
      'src/openai/mapping.ts',
      'src/evals/invariants.ts',
      'src/cluster/follow.ts',
      'src/testkit/index.ts',
    ]) {
      expect((await rulesFor(file)).complexity, file).toEqual([2, 15]);
    }
    for (const file of ['demo/src/main.tsx', 'scripts/rehearse.ts', 'examples/cluster/node.ts']) {
      expect((await rulesFor(file)).complexity, file).toBeUndefined();
    }
  });

  it('fails a function in src/ with 16 paths through it, and passes one with 15', async () => {
    // The rule as the config sets it for src/, run on its own: the whole config would build a
    // TypeScript program for the snippet, as Troupe's test found slow under coverage.
    const complexity = (await rulesFor('src/run/actor.ts')).complexity as Linter.RuleEntry;
    const linter = new Linter({ configType: 'flat' });
    // A function with `ifs` ifs has ifs + 1 paths through it.
    const lint = (ifs: number): string[] => {
      const code = `export function f(n: number): number {\n${Array.from(
        { length: ifs },
        (_, i) => `  if (n === ${String(i)}) return ${String(i)};\n`,
      ).join('')}  return -1;\n}\n`;
      const messages = linter.verify(
        code,
        [
          {
            files: ['**/*.ts'],
            languageOptions: { parser: tseslint.parser },
            rules: { complexity },
          },
        ],
        'src/run/actor.ts',
      );
      return messages.map((m) => `${String(m.ruleId)}: ${m.message}`);
    };
    expect(lint(14)).toEqual([]);
    expect(lint(15)).toEqual([
      "complexity: Function 'f' has a complexity of 16. Maximum allowed is 15.",
    ]);
  });
});
