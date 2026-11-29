// The /evals entry point (milestone 4): recordings of run trees, to read, replay and rehearse them
// with no model and no live system.
export { agentHash } from '../run/fingerprint.js';
export { foldRecording, recordedAgents } from './fold-recording.js';
export { record, type RecordOptions } from './record.js';
export type { AgentSpec, RecordedRun, RecordedTool, Recording } from './recording.js';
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
