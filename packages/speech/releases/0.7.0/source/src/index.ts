// Server runtime and configuration
export { getSpeechFromEnv } from './env.js';
export type { SpeechFromEnvOptions } from './env.js';
export type { SpeechIssueGrantOptions, SpeechOpenStreamOptions, SpeechRuntime } from './runtime.js';

// Client Connection Entrance
export { connectSpeechStreamWithGrant } from './client.js';
export type { ConnectSpeechClientGrantOptions } from './client.js';
export { connectSpeechStreamWithGrantOnNode } from './node-client.js';

// Shared Contract and Errors
export { SpeechError } from './contract.js';
export type {
  SpeechAudioProgressEvent,
  SpeechClientGrant,
  SpeechErrorCode,
  SpeechFinalEvent,
  SpeechFinishResult,
  SpeechPartialEvent,
  SpeechProvider,
  SpeechRecognitionContext,
  SpeechRegion,
  SpeechStream,
  SpeechStreamHandlers,
  SpeechStreamSummary,
} from './contract.js';

// provider Budget Item
export {
  applyTermBudget,
  BAILIAN_TERM_BUDGET,
  SONIOX_TERM_BUDGET,
} from './providers/term-budget.js';
export type { TermBudget, TermBudgetResult } from './providers/term-budget.js';
