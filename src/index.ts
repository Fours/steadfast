// The public API of @kylewillett/steadfast. Export only from here and testkit/index.ts.
// Milestone 1 fills it in task by task: see docs/milestone-1.md.
export type { JsonValue } from './json.js';
export {
  ModelError,
  type JsonSchemaObject,
  type Model,
  type ModelCallOptions,
  type ModelErrorOptions,
  type ModelRequest,
  type ModelResponse,
  type StopReason,
  type ToolCall,
  type ToolResult,
  type ToolSpec,
  type Turn,
  type Usage,
} from './model.js';
export {
  RetryableToolError,
  tool,
  type ApprovalCheck,
  type Tool,
  type ToolContext,
  type ToolDef,
} from './tool.js';
export {
  agent,
  type Agent,
  type AgentOptions,
  type Budget,
  type CheckedBudget,
  type ContextOptions,
  type RunOptions,
} from './agent.js';
export { delegate, type DelegateOptions } from './delegate.js';
export type {
  Approval,
  ApprovalCheckResult,
  CancelReply,
  DecideReply,
  ModelCallReport,
  ModelFailed,
  ModelReplied,
  Outcome,
  Pending,
  PendingApproval,
  RunEvent,
  RunLimits,
  RunMsg,
  RunProgress,
  RunReport,
  RunState,
  RunStatus,
  Start,
  StartReply,
  StepError,
  StepTarget,
  SubRun,
  Watch,
} from './run/types.js';
export { APPROVAL_TAG } from './run/approvals.js';
export { RUN_TAG } from './run/actor.js';
export type { AttemptFailed, ToolCallReport, ToolReturned } from './steps/messages.js';
export {
  foldRun,
  readRun,
  type ReadRunOptions,
  type RunFold,
  type RunTimeline,
  type TimelineApproval,
  type TimelineAttempt,
  type TimelineCompaction,
  type TimelineEvent,
  type TimelineStep,
  type TimelineSubRun,
  type TimelineToolCall,
} from './read-run.js';
export { startRun, type Decision, type RunHandle, type StartRunOptions } from './start-run.js';
