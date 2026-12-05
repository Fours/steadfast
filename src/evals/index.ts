// The /evals entry point (milestone 4): recordings of run trees, to read, replay and rehearse them
// with no model and no live system.
export { agentHash } from '../run/fingerprint.js';
export { foldRecording, recordedAgents } from './fold-recording.js';
export { record, type RecordOptions } from './record.js';
export type {
  AgentSpec,
  RecordedContext,
  RecordedRun,
  RecordedTool,
  Recording,
} from './recording.js';
export { replay, type ReplayOptions, type ReplayResult, type ReplayStep } from './replay.js';
export type { Divergence, Ending, ReplayAssumption } from './compare.js';
export {
  rehearseRun,
  STEP_FAULTS,
  type RehearsalFaults,
  type RehearseRunOptions,
  type StepFault,
} from './rehearse-run.js';
export { INVARIANTS, type AgentRunInvariant } from './invariants.js';
export { CLUSTER_INVARIANTS, type ClusterInvariant } from './cluster-invariants.js';
export {
  evaluate,
  type AgentEnv,
  type ApprovalAnswer,
  type ApprovalAsked,
  type CaseOutcome,
  type CaseRehearsal,
  type CaseResult,
  type EvalCase,
  type EvalConfig,
  type EvalRehearsal,
  type EvalResults,
  type EvaluateOptions,
  type LiveEvalOptions,
  type RehearsalFailure,
  type ReplayEvalOptions,
  type Scores,
} from './evaluate.js';
export { compare, type Comparison, type MetricDifference, type Regression } from './paired.js';
export { report } from './report.js';
export type { Interval } from './stats.js';
