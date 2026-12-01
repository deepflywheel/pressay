export { getSpeechFromEnv } from './env.js';
export type { SpeechFromEnvOptions } from './env.js';
export { connectSpeechStreamWithGrant } from './client.js';
export { connectSpeechStreamWithGrantOnNode } from './node-client.js';
export type { ConnectSpeechClientGrantOptions } from './client.js';
export { SpeechError } from './contract.js';
export type {
  SpeechClientGrant,
  SpeechProvider,
  SpeechRecognitionContext,
  SpeechRegion,
  SpeechErrorCode,
  SpeechFinalEvent,
  SpeechFinishResult,
  SpeechPartialEvent,
  SpeechAudioProgressEvent,
  SpeechStream,
  SpeechStreamHandlers,
  SpeechStreamSummary,
} from './contract.js';
export type {
  SpeechIssueGrantOptions,
  SpeechOpenStreamOptions,
  SpeechRuntime,
} from './runtime.js';

export {
  applyTermBudget,
  BAILIAN_TERM_BUDGET,
  SONIOX_TERM_BUDGET,
} from './providers/term-budget.js';
export type { TermBudget, TermBudgetResult } from './providers/term-budget.js';
