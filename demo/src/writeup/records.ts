// Links from the write-up to the decision records it rests on (milestone 3, T6: every claim
// links to one). The ids are a type, so a link to a record that doesn't exist fails typecheck,
// and test/demo/records.test.ts checks this list against docs/decisions/ and that the page cites
// every record. Record.tsx draws the links.
import { REPO_URL } from '../site/links.ts';

/** Steadfast's records, by number. */
export const RECORDS = {
  '0001': '0001-a-run-is-a-persistent-actor',
  '0002': '0002-steps-run-in-supervised-children',
  '0003': '0003-unfinished-steps-retry-only-when-safe',
  '0004': '0004-built-on-troupe-with-no-other-dependencies',
  '0005': '0005-model-responses-are-journaled-verbatim',
  '0006': '0006-a-sub-agent-is-a-child-run-that-resumes',
  '0007': '0007-approvals-are-durable-waits-in-the-journal',
  '0008': '0008-cancellation-is-journaled-in-every-run',
  '0009': '0009-progress-is-told-to-a-ref',
  '0010': '0010-adapters-apply-their-providers-resend-rules',
  '0011': '0011-the-second-adapter-is-openai-responses',
  '0012': '0012-the-run-view-reads-progress-and-journals',
  '0013': '0013-the-demo-runs-the-package-in-the-browser',
  '0014': '0014-publish-from-ci-with-provenance',
  '0015': '0015-a-recording-is-a-run-trees-journals-and-its-agents',
  '0016': '0016-replay-answers-from-the-recording-until-a-request-departs',
  '0017': '0017-faults-on-models-and-tools-are-drawn-shrunk-and-replayed-by-rehearsal',
  '0018': '0018-evals-score-with-code-and-compare-paired',
  '0019': '0019-the-evals-page-rehearses-in-a-worker-and-opens-seeds-as-recordings',
  '0020': '0020-a-run-on-a-cluster-is-a-remembered-sharded-entity',
  '0021': '0021-callers-follow-a-run-by-a-watch-they-renew',
  '0022': '0022-a-run-being-handed-off-finishes-its-calls-in-flight',
  '0023': '0023-runs-are-rehearsed-on-three-nodes',
  '0024': '0024-what-failover-costs-measured-with-real-processes-on-postgres',
  '0025': '0025-the-cluster-page-runs-its-nodes-in-the-page-and-marks-runs-from-the-journal',
  '0026': '0026-the-api-is-a-committed-report',
  '0027': '0027-each-releases-journals-are-fixtures',
  '0028': '0028-what-1-0-promises',
  '0029': '0029-mutation-testing-on-demand',
  '0030': '0030-audition',
  '0031': '0031-a-run-compacts-its-own-transcript',
  '0032': '0032-provider-side-context-management-is-an-adapter-option',
  '0033': '0033-what-compaction-costs-and-keeps',
  '0034': '0034-replay-and-the-rehearsal-treat-a-compaction-as-a-model-call-of-its-own',
} as const;

export type RecordId = keyof typeof RECORDS;

/** The record on GitHub, rendered, on main. */
export const recordUrl = (id: RecordId) => `${REPO_URL}/blob/main/docs/decisions/${RECORDS[id]}.md`;

/**
 * The Troupe records the write-up leans on, cited as "Troupe's 0006". Only these, so a typo fails
 * typecheck. They aren't in the "every record is cited" check, which is about Steadfast's own.
 */
export const TROUPE_RECORDS = {
  '0003': '0003-injected-scheduler-and-random',
  '0006': '0006-supervision-chosen-at-spawn',
  '0008': '0008-restart-is-a-new-incarnation',
  '0021': '0021-backstage-only-watches',
  '0022': '0022-demo-drives-virtual-time',
  '0024': '0024-publish-from-ci-with-provenance',
  '0026': '0026-remoting-is-at-most-once-behind-a-transport',
  '0029': '0029-a-shard-is-owned-by-whoever-holds-its-lease',
  '0030': '0030-shards-are-placed-by-rendezvous-hashing',
  '0031': '0031-failover-waits-for-the-lease-not-for-downing',
  '0042': '0042-keep-the-majority',
  '0040': '0040-planted-bugs-are-found-by-what-they-break',
  '0041': '0041-a-failure-can-raise-its-backoff-delay',
  '0044': '0044-rehearsal-page-runs-in-a-worker-and-draws-recorded-runs',
  '0045': '0045-backstage-embeds-with-a-mount-function-and-react-inside',
  '0047': '0047-mutation-testing-on-demand',
  '0049': '0049-a-scenario-can-declare-faults-and-history-entries-of-its-own',
} as const;

export type TroupeRecordId = keyof typeof TROUPE_RECORDS;

const TROUPE_REPO_URL = 'https://github.com/Fours/troupe';

/** Troupe's record on GitHub, rendered, on main. */
export const troupeRecordUrl = (id: TroupeRecordId) =>
  `${TROUPE_REPO_URL}/blob/main/docs/decisions/${TROUPE_RECORDS[id]}.md`;
