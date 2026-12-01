// T5's API review, milestone 3: every export of every entry point has TSDoc, and so does every
// public member of an exported class or interface, as Troupe's tsdoc.test.ts checks.
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { exportsOf, program, root } from './helpers/exports.js';

const ENTRIES = [
  `${root}src/index.ts`,
  `${root}src/testkit/index.ts`,
  `${root}src/anthropic/index.ts`,
  `${root}src/openai/index.ts`,
  `${root}src/evals/index.ts`,
  `${root}src/cluster/index.ts`,
];

function documented(symbol: ts.Symbol, checker: ts.TypeChecker): boolean {
  return (
    symbol.getDocumentationComment(checker).length > 0 || symbol.getJsDocTags(checker).length > 0
  );
}

/** The public members of an exported class or interface: no `#private` or `private` ones. */
function publicMembers(symbol: ts.Symbol): ts.Symbol[] {
  if (!(symbol.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Interface))) return [];
  return [...(symbol.members?.values() ?? [])].filter((member) => {
    const name = member.getName();
    if (name.startsWith('#') || name === '__constructor') return false;
    if (member.flags & ts.SymbolFlags.TypeParameter) return false;
    const declaration = member.declarations?.[0];
    if (declaration === undefined) return false;
    return !(ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Private);
  });
}

describe('TSDoc', () => {
  it('documents every public export and its public members', () => {
    const prog = program(ENTRIES);
    const checker = prog.getTypeChecker();
    const missing: string[] = [];
    for (const entry of ENTRIES) {
      for (const [name, symbol] of exportsOf(prog, entry)) {
        if (!documented(symbol, checker)) missing.push(name);
        for (const member of publicMembers(symbol)) {
          if (!documented(member, checker)) missing.push(`${name}.${member.getName()}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });
});
