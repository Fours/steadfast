# AGENTS.md

Guidance for coding agents working in this repo.

## Project

Steadfast is a runtime for durable AI agents in TypeScript, built on Troupe (`@kylewillett/troupe`, in `../troupe`). An agent's run is an event-sourced Troupe actor, and its model and tool calls are supervised children. It's a portfolio project for product engineer roles, and Troupe's first real user.

- Package: `@kylewillett/steadfast`, one package with subpath exports, like Troupe. It's on npm, published only by `.github/workflows/release.yml` on a `v*` tag ([0014](docs/decisions/0014-publish-from-ci-with-provenance.md)). Never `npm publish` by hand, and never push a tag without the user's approval in chat.
- Full plan: [docs/roadmap.md](docs/roadmap.md)
- Milestone specs: `docs/milestone-N.md`. **Work only on the current milestone.** Don't build features from later milestones early, but don't block them either.
- Task status lives in the table at the top of each spec's "Tasks" section. When a task's "Done when" passes, mark it Done there and tick its `- [ ]` boxes in the same commit as the code. Fill in the Commit column with the short hash of the task's commit in the next commit, since a commit can't contain its own hash. When every task is done, update the milestone's row below and tick the spec's "Definition of done".

| # | Milestone | Status |
| --- | --- | --- |
| 1 | Durable agent runs: the run as a persistent actor, supervised steps, recovery, budgets, testkit | Done — [spec](docs/milestone-1.md) |
| 2 | Agent trees and people: sub-agents, approvals, cancellation, progress events | Done — [spec](docs/milestone-2.md) |
| 3 | Run inspector, demo site, first npm release | Done — [spec](docs/milestone-3.md) |
| 4 | Evals on replay: recorded runs, fault injection from a seed, an eval harness | Done — [spec](docs/milestone-4.md) |
| 5 | Many runs across nodes, on Troupe's cluster sharding | Done — [spec](docs/milestone-5.md) |
| 6 | 1.0: the API's shape, journals across versions, and hardening | Done — [spec](docs/milestone-6.md) |
| 7 | Long runs: context management | Not started — [spec](docs/milestone-7.md) |

## Stack

- Node 22.18 or later (CI runs 22, 24 and 26), TypeScript in strict mode, ESM
- `@kylewillett/troupe` as a peer dependency (`^1.5.0`, which a replay line needs for its scenario version, as `/cluster` needs 1.4.0 for `cluster.system`; CI also tests the range's lowest version), and no other runtime dependencies
- Vitest for tests, ESLint and Prettier

## Commands

```bash
npm install
npm run lint
npm run typecheck   # editor config, then the build config with no Node types
npm test
npm run coverage    # enforces 90% lines on src/
npm run test:histories   # the example's rehearsal, seeds 1 to 1,000 on one node and three, against test/fixtures/histories.json, and a compacting tree's
npm run histories:record # records those hashes again, for a change that means to change what a run does
npm run build       # tsc → dist/
npm run example:check   # the incident-triage example, against dist/
npm run check:package   # the tarball's files, the API reports, publint and attw, after a build
npm run api         # builds, then rewrites the API reports in docs/api/ (0026)
npm run journals:record   # builds, then records dist/'s journals into test/fixtures/journals/unreleased/ (0027)
npm run journals:record -- <version>   # a version from npm, into its own folder, once it's published
npm run smoke -- <version or .tgz>   # the README's quick starts, on Node 22, 24 and 26, in Docker
npm run audition -- --round 1   # agents with only the package try audition/tasks/; spends tokens, never in CI (0030)
npm run mutate      # Stryker on the fold and the invariants, a score per file; on demand, not on every push (0029)
npm run demo:dev    # the demo site on Vite
npm run test:e2e    # builds the demo, then Playwright in Chromium
npm run deploy      # the demo site to steadfast.kylewillett.com; needs AWS, see DEPLOY.md
```

Before you say a task is done, run lint, typecheck, test, coverage and build, and make sure they all pass. Run `check:package` too when a change touches `package.json`, an entry point or what ships.

## Working with Troupe

- Troupe lives in `../troupe` and is on npm. Read its README and `docs/decisions/` before designing around how it behaves. Its rules hold here too: state is a plain value, one message at a time per actor, `tell` never throws, and time and chance are injected.
- If Steadfast needs something Troupe doesn't have, don't work around it here. Write down what's missing in the spec's open questions, and raise it, so it can be added to Troupe properly.
- Depend on Troupe's public entry points only, never on files under its `src/`.

## Rules that must hold

- **The core is runtime-agnostic** ([0004](docs/decisions/0004-built-on-troupe-with-no-other-dependencies.md)). No `node:*` imports, no `process` or `Buffer`, and no Node types in the build. Node-only features get their own entry point.
- **Time, scheduling and chance are injected.** Read time through Troupe's scheduler (`ctx.now()`) or an injected clock, schedule through actor timers, and draw chance from the system's random. Never call `Date.now()`, `setTimeout` or `Math.random()` in `src/`.
- **The journal is the run** ([0001](docs/decisions/0001-a-run-is-a-persistent-actor.md)). Everything a run learns from the outside world, every model response and tool result, is an event before the run acts on it. `onEvent` stays pure.
- **Side effects happen in children** ([0002](docs/decisions/0002-steps-run-in-supervised-children.md)). The run actor never calls a model or a tool itself.
- **Model responses are journaled verbatim** ([0010](docs/decisions/0010-adapters-apply-their-providers-resend-rules.md), superseding [0005](docs/decisions/0005-model-responses-are-journaled-verbatim.md)). Never rewrite, trim or reorder a provider's content blocks in `raw` or the journal. They go back to the provider as they came, except where the provider documents a rule for resending them, which the adapter applies when it maps a turn back, citing the rule.
- **Providers are adapters over structurally typed clients.** Steadfast never imports a provider SDK at runtime. An adapter's SDK is an optional peer dependency, imported only from that adapter's entry point.
- Invalid options throw when they're passed in, never later.
- **A release's journals are fixtures** ([0027](docs/decisions/0027-each-releases-journals-are-fixtures.md)). Once a version is on npm, `npm run journals:record -- <version>` records its folder in `test/fixtures/journals/`, and its release task commits it. A folder is never changed after that. A change to what a run journals records `unreleased/` from `dist/`, so the new journals fold and resume before they're released, and records it again with each later such change. The release's folder replaces it. `scripts/journal-runs.ts`' agents are what every fixture is read with, so add to them rather than changing them.
- **The API reports change only on purpose** ([0026](docs/decisions/0026-the-api-is-a-committed-report.md)). `docs/api/` holds each entry point's declarations, and `check:package` fails when the build's differ. A commit that means to change the API runs `npm run api` and commits the reports with the code. A line removed or changed in a report outside a major version needs a reason in the changelog. Never regenerate the reports just to make the check pass.

## Releasing

A release is a task of its own, after the changelog's entry is written.

1. Set the version in `package.json` and `src/version.ts`, and date the changelog's entry. `runStarted` journals the version, so run `npm run example:record` and `npm run histories:record` too, and check that the version is all that changed. Every line removed or changed in an API report since the last release has its reason there.
2. Run every check above, then `npm pack` and `npm run smoke -- <the .tgz>`, and push. CI runs every Node line and the lowest Troupe in the peer range.
3. Ask the user, in chat, to approve the tag. Only then push `v<version>`. `.github/workflows/release.yml` runs CI again and publishes with provenance.
4. Run `npm run smoke -- <version>` against npm.
5. Run `npm run journals:record -- <version>`, delete `unreleased/` if it's there, and commit the version's folder ([0027](docs/decisions/0027-each-releases-journals-are-fixtures.md)).
6. Run `npm run deploy` when the site changed, then the Playwright suite against it, as `DEPLOY.md` says.

## Tests

- Use Troupe's testkit (`createTestKit`) and Steadfast's scripted models for everything. Tests never call a real model or the network, and never use real sleeps or timers.
- Every behaviour listed in a milestone spec's "Done when" needs a test.
- Use `expectTypeOf` type tests for API typing claims.
- Keep line coverage on `src/` at 90% or higher.
- **Mutation testing guards the fold and the invariants** ([0029](docs/decisions/0029-mutation-testing-on-demand.md)). A change to a file `scripts/mutate.ts` mutates runs `npm run mutate -- --target <name>` before it's committed. Each new survivor is killed by a test, or added to 0029's table of equivalent mutants with why, never hidden with a `// Stryker disable` comment, and the score stays at or above the target's floor.
- In the tests `scripts/mutate.ts` lists, build invariants and agents inside each test, never at module level. Stryker turns a mutant on after a file's module code has run, so anything built there is built with every mutant off.
- Prove that the important tests can fail. After a task's tests pass, temporarily break each key behaviour, such as resuming at the right step or the idempotency key staying stable across retries. Check that a test fails, then restore the code, and say in the commit message what you broke.

## Style

- Strict TypeScript: no `any`, and no non-null `!` unless a comment explains why.
- Integer milliseconds everywhere.
- Keep functions small and pure where possible. I/O and scheduling belong at the edges.
- Write comments that explain why, not what.
- Every public export, and every member of an exported interface or class, has a TSDoc comment (`test/tsdoc.test.ts`). A change to an entry point's exports updates `test/package.test.ts`'s lists. A new entry point goes in `scripts/entry-points.ts` too. A `{@link}` names only what its own entry point exports; write anything else in backticks.

## Commits

- Never add an attribution line for Claude or any other AI to commit messages. That includes `Co-Authored-By: Claude ...` trailers and "Generated with ..." footers.

## Design decisions

`docs/decisions/` holds one numbered record per design choice: the context, the decision, the alternatives, the evidence and the consequences. See `docs/decisions/README.md` for the format and the index.

- Read the related records before changing anything they cover.
- When you make or change a decision, add or update its record in the same commit as the code. Never rewrite an Accepted record. Supersede it with a new one instead.
- When a test proves a Proposed record, fill in its Evidence section and change its status to Accepted.
