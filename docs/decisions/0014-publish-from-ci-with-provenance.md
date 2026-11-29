# 0014. Publish from CI with trusted publishing and provenance, starting at 0.1.0, with the peer range tested at both ends

- **Status:** Accepted
- **Date:** 2026-11-28
- **Milestone:** 3

## Context

Steadfast goes on npm for the first time in milestone 3. Publishing from a laptop needs a long-lived npm token or a login there, and nothing ties the tarball to a commit, so a reader of the npm page has to trust that `dist/` was built from what's on GitHub with the tests passing. The API will move in milestones 4 and 5. And Steadfast's one required peer, Troupe, is a package of its own with its own releases: a peer range is a promise about versions of it, which nobody checks unless CI does. Troupe solved the publishing half in its [0024](https://github.com/Fours/troupe/blob/main/docs/decisions/0024-publish-from-ci-with-provenance.md), after rate-limiter's 0025, and this record follows it, with the peer range added.

## Decision

- **`.github/workflows/release.yml` publishes when a `v*` tag is pushed, and only then.** It runs CI's whole workflow first (`ci.yml`, as a reusable workflow): every Node line, the lowest Troupe, the package checks and the Playwright job. The publish job waits for all of it.
- **It refuses a tag that doesn't name exactly the version in `package.json`** (`v0.1.0` for `0.1.0`), with `scripts/check-release-tag.ts`. It also refuses a prerelease, since it publishes to the `latest` dist-tag, a `CHANGELOG.md` without a dated entry for the version, since the changelog ships in the tarball, and a tagged commit that isn't on `main`.
- **Trusted publishing, with no npm token anywhere.** npm trusts this repository's `release.yml`, run in the `npm` GitHub environment, and nothing else. The publish job alone gets `id-token: write`, and npm exchanges GitHub's short-lived OIDC token for one publish. The `npm` environment only accepts deployments from `v*` tags.
- **Provenance comes with it.** Publishing through OIDC from a public repository makes npm attach a signed provenance statement naming the commit, workflow and run that built the tarball. `repository` in `package.json` has to name this repository exactly.
- **Node 24 publishes,** since trusted publishing needs npm 11.5.1 or later and Node 22 ships npm 10. The job checks npm's version before it tries.
- **What ships is checked before it ships.** An API review came first: `test/package.test.ts` checks each entry point's exact export list against `dist/`, at runtime and in its declarations, and `test/tsdoc.test.ts` checks that every export and every member of an exported interface or class has TSDoc. `scripts/check-pack.ts` fails on any file in the tarball outside `dist/`'s JavaScript and declarations, the README, the licence, the changelog and `package.json`, on a source map, on any file `exports` names that's missing, on any dependency, and on any peer but Troupe and the two provider SDKs, which must be optional ([0004](0004-built-on-troupe-with-no-other-dependencies.md)). `publint` checks `package.json`, and `attw --pack --profile esm-only` checks that every entry point's types resolve. All of it runs in CI and again in the publish job, as `npm run check:package`.
- **The peer range is what CI tests.** Troupe's peer range is `^1.0.0`. CI's `troupe-lowest` job installs the lowest version the range allows, read from `package.json` by `scripts/lowest-troupe.ts`, and runs typecheck, the tests, the build and the example on it. `check` runs on the locked version. A range whose floor nobody tested can't be written, since the job reads the floor from the range itself.
- **The first version is 0.1.0.** Under 0.x semver promises nothing between minor versions, which is honest while milestones 4 and 5 can still move the API.
- **A placeholder creates the package by hand.** npm sets up a trusted publisher in an existing package's settings, so `0.0.0-placeholder.0`, an empty package, is published once from a laptop under the `placeholder` dist-tag, then deprecated. Every real version comes from CI.
- **A smoke test runs what users run.** `scripts/smoke.sh` installs a tarball, or a published version, with Troupe, into an empty folder in Docker, and runs the README's quick start as written on Node 22, 24 and 26, by type stripping. The quick start runs on a scripted model, so it needs no key, and prints its run's report.
- **No GitHub Release.** `CHANGELOG.md` ships in the package and is on GitHub.

## Alternatives considered

| Option | Why not |
| --- | --- |
| Publish by hand with `npm publish` | Needs a login or token on a laptop, runs whatever is in the working tree, and gives no provenance. |
| An npm automation token in a GitHub secret | A long-lived secret that can publish from anywhere if it leaks. Trusted publishing replaces it. |
| Publish 0.1.0 by hand, then CI from 0.1.1 | 0.1.0, the version people see first, would have no provenance. The placeholder costs one throwaway version instead. |
| Publish on every push to `main` (semantic-release, changesets) | More machinery than a solo project needs, and every release should be a decision, not a side effect of a push. |
| Keep Troupe's peer range at `>=0.3.2 <0.5.0`, as milestone 3's T1 left it | Troupe 1.0.0 is npm's `latest`, so `npm install @kylewillett/troupe @kylewillett/steadfast` would fail on the peer. |
| `>=0.3.2 <0.5.0 \|\| ^1.0.0` | Supports Troupe versions no Steadfast user has ever run with, since nothing was published before. 0.3.2 has no `/backstage/ui`, so a job on it could test only part of the repo. And Troupe 1.0 promises its API, which 0.x didn't. |
| Test only the locked Troupe | The range's floor would be a guess. A Troupe minor that adds what Steadfast starts using would raise the real floor without anyone noticing. |
| Start at 1.0.0 | The API moves in milestones 4 and 5. 1.0 would promise a stability it can't keep. |
| Ship source maps, with `src/` | Doubles the tarball for stack traces that only `--enable-source-maps` reads. Without `src/`, the maps point at nothing, so the build makes none. |
| A quick start on Claude, run by the smoke test with a key | A key in CI for a smoke test, a network call in every release, and a quick start a reader can't run without an account. The README shows the Claude version right after the one that runs. |

## Evidence

Before the tag, on 2026-11-28:

- **The API review** removed nothing. `test/package.test.ts` lists 104 names on four entry points and checks them against `dist/`, at runtime from a separate Node process and in the `.d.ts` files. It also checks that no entry point loads a Node built-in or anything outside `dist/` but Troupe's own `dist/`, and that the main entry and `/testkit` load no adapter. `test/tsdoc.test.ts` found no undocumented export and 113 undocumented members, which all have TSDoc now.
- **What ships:** `check-pack.ts`, `publint` and `attw --pack --profile esm-only` pass, on 68 files. `test/scripts/check-pack.test.ts` covers a source map, a declaration map, source, a test, a stray top-level file, a stray file in `dist/`, a missing entry point file and a missing licence, each kind of dependency, a peer that shouldn't be there, a required SDK, an optional Troupe and a missing one.
- **The tag check:** `test/scripts/check-release-tag.test.ts`, as Troupe's, covers a matching tag, eight mismatched ones, a prerelease, seven changelogs that aren't ready, and the script's exit codes.
- **The peer range:** typecheck, the demo's included, and all of the unit tests passed on Troupe 1.0.0 before the range moved to it. `test/scripts/lowest-troupe.test.ts` covers the ranges `lowestVersion` reads, the ones it refuses, and what the script prints for `package.json`.
- **What users get:** `scripts/smoke.sh` on the `npm pack` tarball installed it with Troupe 1.0.0 and ran the README's quick start on Node 22.23.5, 24.22.3 and 26.13.1, and each printed `completed Payments is timing out. Roll back its last deploy.`

The release, on 2026-11-28:

- **The release run.** `v0.1.0` on `37e6f00` started [run 46205022536](https://github.com/Fours/steadfast/actions/runs/46205022536). Its `ci` jobs, `check` on Node 22, 24 and 26, `troupe-lowest` and `demo`, all passed before the publish job started, and the publish job passed the npm version, tag and `main` checks and `check:package` again.
- **Trusted publishing refuses a mismatch.** The first attempt's `npm publish` got a 404 from npm, with nothing published, because the trusted publisher's settings on npmjs.com didn't match the run yet. Once they were corrected, rerunning the publish job alone published 0.1.0 from the same tag, as Consequences says it can. No npm token was involved either time.
- **Provenance.** npm signed a provenance statement and published it to Sigstore's transparency log ([entry 4167817986](https://search.sigstore.dev/?logIndex=4167817986)). The registry shows 0.1.0 with 68 files, `gitHead` `37e6f001f7a883154b35bd16c2d4847cc5beaea6`, and an `https://slsa.dev/provenance/v1` attestation, and `npm audit signatures` verifies its registry signature and attestation. `latest` moved from the placeholder to 0.1.0.
- **What users get.** `scripts/smoke.sh 0.1.0`, from npm, printed `completed Payments is timing out. Roll back its last deploy.` on Node 22.23.5, 24.22.3 and 26.13.1.

## Consequences

- Releasing is: bump `version`, date the changelog, commit, tag `vX.Y.Z` on `main`, push the tag. A wrong tag or an undated changelog fails before anything is published.
- A failed publish job can be rerun on its own, on the same tag, once its cause is fixed.
- The trusted publisher's settings on npmjs.com must match exactly: owner `Fours`, repository `steadfast`, workflow `release.yml`, environment `npm`. Renaming any of them stops publishing until it's set up again.
- Raising Troupe's floor is a change to the peer range, which the `troupe-lowest` job then tests. Moving the locked version alone leaves the floor tested.
- `0.0.0-placeholder.0` stays on npm, deprecated, and `0.0.0-stage`, which npm's staged-publishing setup made when the package was created, stays too.
- Removing something public now costs a minor version, and after 1.0 a major one. A name added to or dropped from an entry point fails `test/package.test.ts` until its list changes, so each change to the API is made on purpose.
