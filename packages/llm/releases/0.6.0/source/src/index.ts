// 产品拿模型 runtime 只有一种方式：getLlmFromEnv({ profile? })，
// 事实全部来自产品自己的 DF_LLM_* env（packages/llm/control-plane/calls.md、env.md）。
// adapter 构造原语是包内实现细节，不对产品公开。
export { getLlmFromEnv } from './env.js';
export type { LlmFromEnvOptions } from './env.js';
export { LlmError, unsupported } from './contract.js';
export type {
  LlmCallDiagnostics,
  LlmCapabilities,
  LlmCitation,
  LlmErrorCode,
  LlmFinishReason,
  LlmGroundingCitation,
  LlmGroundingRequest,
  LlmGroundingResult,
  LlmIdentity,
  LlmMessage,
  LlmProvider,
  LlmRequest,
  LlmResult,
  LlmRuntime,
  LlmSearchOptions,
  LlmStreamEvent,
  LlmTool,
  LlmToolCall,
  LlmUserContentPart,
  LlmUsage,
} from './contract.js';
