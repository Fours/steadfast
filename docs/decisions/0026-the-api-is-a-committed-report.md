# 0026. The public API's shape is a committed report, checked in CI, and a change to it is a reviewed commit

- **Status:** Accepted
- **Date:** 2026-12-02
- **Milestone:** 6

## Context

1.0 will promise each entry point's exports, and `test/package.test.ts` already checks their names. Nothing checks their shape. A field made required, a parameter narrowed or a return type changed keeps every name and passes every test that doesn't happen to call it that way, so it could ship in a minor version without anyone deciding to. Users' code compiles against that shape, so a change to it should be a commit someone means, with the change in front of the reviewer. Troupe solved the same problem in its [0046](https://github.com/Fours/troupe/blob/main/docs/decisions/0046-the-api-is-a-committed-report.md), and this follows it.

## Decision

Each of the six entry points has a report of its public declarations in `docs/api/`, built from `dist/`, and committed: `steadfast.api.md` for the main entry, then `testkit`, `anthropic`, `openai`, `evals` and `cluster`. `npm run api` builds the package and rewrites them. `check:package`, which CI runs after `build` on Node 22, 24 and 26, and the release workflow runs before `npm publish`, runs `node scripts/api.ts --check`. That fails with a diff when a report differs from the build.

- **The tool is [API Extractor](https://api-extractor.com)** 7.60.2, pinned, as in Troupe. It bundles TypeScript 6.0.3, the version this repo builds with. Its `.api.md` is a format reviewers know: one declaration per block, sorted, without comments, so it diffs well.
- **One list, no config files.** `scripts/entry-points.ts` lists the entry points, with each one's specifier, subpath, declarations, source and report. `scripts/api.ts` builds each one's API Extractor config from that list in memory. `test/tsdoc.test.ts` reads the same list, and `test/api.test.ts` checks it against `package.json`'s exports. The milestone spec had the configs generated from `test/package.test.ts`'s list, but a script can't import a test file without running its tests. So the list of entry points moved to `scripts/`, and `test/package.test.ts` reads it too. The names each entry point exports stay on `test/package.test.ts`'s lists, which are still the one source of what's public, and that test checks they cover exactly the listed entry points.
- **Only what every runtime has.** Each report is compiled against ES2023 and `src/globals.d.ts`, with no Node or DOM types, as the build is ([0004](0004-built-on-troupe-with-no-other-dependencies.md)). So a declaration that names a Node type fails the check. The globals file is needed because `ToolContext.signal` is an `AbortSignal`, which the build declares there and a user's runtime provides. Troupe's list gives each entry point a runtime, since three of its twelve are Node-only. All six of Steadfast's run anywhere, so its list has no such field.
- **A "Not exported" section.** API Extractor reports each declaration an entry point exports. It leaves out any declaration the entry point names but doesn't export, with only a warning. So `scripts/api.ts` adds a section to each report:
  - a line for each such name that another entry point exports, saying which one, such as `/testkit`'s `Model`, from the main entry
  - in full, without comments, each declaration that no entry point exports, following what that declaration names in turn

  Today all six reports have only the first kind. Five have the section, and the main entry has none. The section is there so that an export dropped from one entry point still shows in the others' reports (see Evidence). Troupe's types aren't followed into the section. Instead, each report opens with the imports from Troupe that its declarations name, such as `/cluster`'s `Cluster` from `@kylewillett/troupe/cluster`. That shows the review which of Troupe's types Steadfast's API leans on. Their shape is for Troupe's own reports to show.
- **Which of API Extractor's checks are on.** Every check is an error unless it's turned off here. Two found problems the existing tests miss, and stay on:
  - `ae-unresolved-link` found seven `{@link}`s that went nowhere. Six pointed from one entry point to another's export, such as `/testkit`'s `{@link Model}` and `/evals`' `{@link readRun}`. API Extractor resolves a link only within its own entry point, and a package-qualified `{@link @kylewillett/steadfast#Model}` didn't resolve either. Some of these did work in an editor, because the declaration file imports the type, but two, `ModelError` and `readRun`, weren't imported. All six are now plain names in backticks. The seventh, `RunState.attempts`' `{@link attemptKey}`, named an internal function, so the comment now spells out the key.
  - `ae-undocumented` found that `Tool`'s `idempotent`, `timeoutMs` and `needsApproval`, re-declared from `ToolDef` as required, had no comments of their own. `test/tsdoc.test.ts` passed them, because TypeScript gives an overriding property its base's comment. Each now has one, saying what the definition's default became.

  Turned off, as in Troupe:
  - `ae-missing-release-tag`, since Steadfast doesn't use release tags and everything an entry point exports is public
  - `ae-forgotten-export`, which the section above replaces
  - TSDoc's syntax checks, which flag JSDoc's `@param opts.name` and the braces and `>` in prose and examples, though nothing renders these comments through TSDoc's parser
- **The provider SDKs aren't needed.** The spec expected API Extractor to need the optional peer SDKs installed to read the adapters' declarations. It doesn't. The adapters type their clients structurally ([0004](0004-built-on-troupe-with-no-other-dependencies.md)), and the SDKs appear only in TSDoc examples, so no declaration imports them.
- **When a report may change.** Only in a commit that means to change the API, with the reports regenerated in that commit. A line removed or changed in a report outside a major version needs a reason in the changelog, which AGENTS.md says. Not every changed line is a break, since a widened parameter is fine and a narrowed one isn't. So the report doesn't judge compatibility: the diff puts the question to the reviewer. A changed TSDoc comment changes no report, since reports carry no comments.

## Alternatives considered

| Option | Why not |
| --- | --- |
| A script of our own on the TypeScript compiler API | It would need its own rules for sorting, printing and what's reachable, where API Extractor has years of them, and Troupe already uses it, so one format across both packages. |
| Six committed `api-extractor.json` files | They'd be generated from the list anyway, and a committed copy can drift from it. |
| Configs generated from `test/package.test.ts`, as the spec said | Importing a test file from a script runs its `describe`s. A list in `scripts/`, read by the test, keeps one source with no such coupling. |
| Package-qualified links, `{@link @kylewillett/steadfast#Model}` | Tried: API Extractor still looks the name up in the entry point the comment is in, and fails. |
| Turning `ae-unresolved-link` off, since some cross-entry links work in editors | Two of the six didn't work anywhere, and the check is what found them. A name in backticks reads the same. |
| A compatibility checker that tells breaking changes from additions | What's breaking for a parameter is the opposite of what's breaking for a return type. A reviewer reading a small diff does it better, and the changelog rule makes them write the reason down. |

## Evidence

- **Every entry point has a report.** `docs/api/` holds six, 1,586 lines in all, `steadfast.api.md` the largest at 709. `test/api.test.ts` checks three things:
  - the list in `scripts/entry-points.ts` is exactly `package.json`'s exports, in its order, with the same declarations
  - each entry point has a config API Extractor accepts
  - each entry point has a committed report

  `test/package.test.ts` checks that its export lists cover exactly the same entry points. Removing `/evals` from the list failed both.
- **A changed shape fails the check.** `test/api.test.ts` builds the package into a folder of its own and edits its declarations as a change to `src/` would. Then it runs the check against the committed `steadfast.api.md` and `testkit.api.md`. The check fails, with the lines in the diff, in four cases:
  - when `RunLimits.maxTokens` becomes required
  - when `readRun`'s `runId` becomes `string | number`
  - when `delegate` is no longer exported
  - when `ModelRequest` is no longer exported. Then `/testkit`'s report, whose API names it, prints its declaration in full in the "Not exported" section.

  With the section turned off, that last case failed, and so did the unchanged build, against reports written with it on. End to end, making `maxTokens` required in `src/run/types.ts` and running `npm run build && npm run check:package` failed with that line's diff.
- **A changed comment doesn't.** Rewording `RunLimits.maxTokens`' TSDoc passes the check, in the same test.
- **CI runs it.** `check:package` runs `node scripts/api.ts --check` after `build` in CI's `check` job, on each Node line, and in the release workflow's publish job before `npm publish`.
- **Speed.** `node scripts/api.ts --check` takes 1.1 s for all six on an Apple M5 Pro with Node 26.12.1, so `check:package` stays quick.

## Consequences

- A commit that changes the API shows it twice, in `src/` and in `docs/api/`. AGENTS.md says the second needs a changelog reason when a line is removed or changed outside a major version.
- A `{@link}` must name something its own entry point exports. Elsewhere, write the name in backticks.
- API Extractor is a dev dependency, pinned to the version that bundles this repo's TypeScript. When TypeScript moves, API Extractor moves with it, and the reports may change format without the API changing. That commit says so.
- T6's review reads the reports, so its table of every entry point's names comes from them, and the reports show only the changes its record, 0028, lists.
