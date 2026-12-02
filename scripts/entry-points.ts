// The package's six entry points, once: what each is called, where its declarations are built and
// written from, and where its API report goes (decision 0026). test/package.test.ts,
// test/tsdoc.test.ts and scripts/api.ts all read this list, and test/api.test.ts checks it against
// package.json's exports. The names each one exports stay on test/package.test.ts's lists.
//
// Every entry point is runtime-agnostic (decision 0004), so unlike Troupe's list this one has no
// runtime: each one's declarations may name nothing beyond ES2023's own.

/** One entry point of the package. */
export interface EntryPoint {
  /** The specifier a user imports, such as `@kylewillett/steadfast/testkit`. */
  readonly specifier: string;
  /** Its key in package.json's `exports`. */
  readonly subpath: string;
  /** Its declarations, relative to the repository root, as package.json's `types` names them. */
  readonly types: string;
  /** The file its declarations are built from, relative to the repository root. */
  readonly source: string;
  /** Its API report's file name in docs/api/. */
  readonly report: string;
}

const PACKAGE = '@kylewillett/steadfast';

function entry(subpath: string): EntryPoint {
  const folder = subpath === '.' ? '' : `${subpath.slice(2)}/`;
  return {
    specifier: subpath === '.' ? PACKAGE : `${PACKAGE}/${subpath.slice(2)}`,
    subpath,
    types: `dist/${folder}index.d.ts`,
    source: `src/${folder}index.ts`,
    report: `${subpath === '.' ? 'steadfast' : subpath.slice(2)}.api.md`,
  };
}

/** Every entry point, in package.json's order. */
export const ENTRY_POINTS: readonly EntryPoint[] = [
  entry('.'),
  entry('./testkit'),
  entry('./anthropic'),
  entry('./openai'),
  entry('./evals'),
  entry('./cluster'),
];
