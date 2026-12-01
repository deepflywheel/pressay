// adapter 共享的请求校验与超时/取消组合。
// 不支持的形态在发送前失败，不做有损降级（adapters.md）。

import {
  LlmError,
  unsupported,
  type LlmCapabilities,
  type LlmGroundingRequest,
  type LlmRequest,
} from '../contract.js';

export function invalidRequest(message: string): LlmError {
  return new LlmError('invalid_request', message, false);
}

/** @deprecated search 校验已并入 validateRequest；此入口只翻译旧 searchMode。 */
export function validateGroundingRequest(request: LlmGroundingRequest): void {
  if (request.searchMode !== 'auto' && request.searchMode !== 'required') {
    throw invalidRequest('searchMode 只支持 auto 或 required');
  }
  validateRequest({ ...request, search: { mode: request.searchMode } });
}

export function invalidResponse(message: string): LlmError {
  return new LlmError('invalid_response', message, false);
}

export function validateRequest(request: LlmRequest): void {
  if (!Array.isArray(request.messages) || request.messages.length === 0) {
    throw invalidRequest('messages 不能为空');
  }
  for (const message of request.messages) {
    if (message.role !== 'user' && typeof message.content !== 'string') {
      throw invalidRequest('只有 user 消息支持多模态 content');
    }
    if (message.role === 'system' && message.cachePrefixLength !== undefined &&
      !(Number.isInteger(message.cachePrefixLength) && message.cachePrefixLength > 0 &&
        message.cachePrefixLength <= message.content.length)) {
      throw invalidRequest('cachePrefixLength 必须是系统消息内有效的正整数位置');
    }
    if (message.role === 'user' && Array.isArray(message.content)) {
      if (message.content.length === 0) throw invalidRequest('多模态 content 不能为空');
      for (const part of message.content) {
        if (part.type === 'text' && !part.text) throw invalidRequest('文本 part 不能为空');
        if (part.type === 'image' && part.data.byteLength === 0) {
          throw invalidRequest('图片 part 不能为空');
        }
      }
    }
  }
  for (const tool of request.tools ?? []) {
    if (!tool.name?.trim()) {
      throw invalidRequest('tool 必须有非空 name');
    }
    if (typeof tool.parameters !== 'object' || tool.parameters === null) {
      throw invalidRequest('tool parameters 必须是 JSON Schema object');
    }
  }
  if (request.toolChoice && !request.tools?.length) {
    throw invalidRequest('toolChoice 必须配合 tools');
  }
  const toolChoice = request.toolChoice;
  if (typeof toolChoice === 'object') {
    if (!request.tools?.some((tool) => tool.name === toolChoice.name)) {
      throw invalidRequest('toolChoice.name 必须引用已定义 tool');
    }
  }
  if (
    request.responseFormat !== undefined &&
    request.responseFormat !== 'text' &&
    request.responseFormat !== 'json_object'
  ) {
    throw invalidRequest('responseFormat 只支持 text 或 json_object');
  }
  if (
    request.temperature !== undefined &&
    !(Number.isFinite(request.temperature) && request.temperature >= 0 && request.temperature <= 2)
  ) {
    throw invalidRequest('temperature 必须在 0–2 之间');
  }
  if (
    request.maxOutputTokens !== undefined &&
    !(Number.isInteger(request.maxOutputTokens) && request.maxOutputTokens > 0)
  ) {
    throw invalidRequest('maxOutputTokens 必须是正整数');
  }
  if (request.search !== undefined) {
    if (request.search.mode !== 'auto' && request.search.mode !== 'required') {
      throw invalidRequest('search.mode 只支持 auto 或 required');
    }
  }
}

/**
 * 组合合法性判定统一走 contract 的 unsupported()（calls.md）；
 * adapter 在 validateRequest 之后、发送之前用自己声明的能力调用本函数 fail-fast。
 */
export function assertSupported(
  capabilities: LlmCapabilities,
  request: LlmRequest,
): void {
  const reason = unsupported(capabilities, request);
  if (reason) throw invalidRequest(reason);
}

export interface CallSignal {
  readonly signal: AbortSignal;
  /** 区分调用方主动取消（aborted）与包级超时（timeout）。 */
  abortError(): LlmError;
}

export interface StreamCallSignal extends CallSignal {
  /** 只在等待供应商的首个响应或下一个流事件时计时。 */
  arm(): void;
  disarm(): void;
  dispose(): void;
}

export function createCallSignal(
  request: LlmRequest,
  timeoutMs: number,
): CallSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = request.signal
    ? AbortSignal.any([request.signal, timeoutSignal])
    : timeoutSignal;
  return {
    signal,
    abortError(): LlmError {
      if (request.signal?.aborted) {
        return new LlmError('aborted', '调用已被调用方取消', false);
      }
      return new LlmError('timeout', `调用超过 ${timeoutMs}ms 超时上限`, true);
    },
  };
}

/**
 * 流式调用的 timeout 是供应商静默上限，而不是整段生成的总时长。
 * 计时器由 adapter 在每次等待网络响应/下一个事件前后启停，避免长内容在持续
 * 交付 delta 时仍被总时长硬切断，也避免消费者处理单个 delta 时误触超时。
 */
export function createStreamCallSignal(
  request: LlmRequest,
  timeoutMs: number,
): StreamCallSignal {
  const timeoutController = new AbortController();
  const signal = request.signal
    ? AbortSignal.any([request.signal, timeoutController.signal])
    : timeoutController.signal;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const disarm = () => {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
  };

  return {
    signal,
    arm() {
      disarm();
      if (signal.aborted) return;
      timer = setTimeout(() => timeoutController.abort(), timeoutMs);
      timer.unref?.();
    },
    disarm,
    dispose: disarm,
    abortError(): LlmError {
      if (request.signal?.aborted) {
        return new LlmError('aborted', '调用已被调用方取消', false);
      }
      return new LlmError(
        'timeout',
        `供应商连续 ${timeoutMs}ms 未交付流事件`,
        true,
      );
    },
  };
}

export async function nextStreamEvent<T>(
  iterator: AsyncIterator<T>,
  call: StreamCallSignal,
): Promise<IteratorResult<T>> {
  call.arm();
  try {
    return await iterator.next();
  } finally {
    call.disarm();
  }
}

export function isAbortLike(error: unknown): boolean {
  return (
    error instanceof DOMException &&
    (error.name === 'AbortError' || error.name === 'TimeoutError')
  );
}

/**
 * 最小 SSE 解码：按空行分帧，聚合 `data:` 行；`event:`、`id:` 与注释行忽略。
 * 每次等待网络分块前 arm 静默计时，拿到分块即 disarm（与 nextStreamEvent 同策略）。
 */
export async function* readSseData(
  body: ReadableStream<Uint8Array>,
  call: StreamCallSignal,
): AsyncIterable<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      call.arm();
      let chunk: Awaited<ReturnType<typeof reader.read>>;
      try {
        chunk = await reader.read();
      } finally {
        call.disarm();
      }
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      let boundary: number;
      while ((boundary = buffer.search(/\r?\n\r?\n/)) !== -1) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary).replace(/^\r?\n\r?\n/, '');
        const dataLines = frame
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice('data:'.length).trimStart());
        if (dataLines.length > 0) yield dataLines.join('\n');
      }
    }
    // 流末尾可能残留未以空行结尾的最后一帧。
    const tailLines = buffer
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice('data:'.length).trimStart());
    if (tailLines.length > 0) yield tailLines.join('\n');
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
