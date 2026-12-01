import type {
  LlmCapabilities,
  LlmIdentity,
  LlmProvider,
  LlmRequest,
  LlmResult,
  LlmRuntime,
  LlmStreamEvent,
  LlmUsage,
} from '@deepflywheel/llm';

/**
 * The only instance of LlmRuntime substitute.
 *
 * Prepare one copy of each of the previous four test case files by hand (draft-engine / rewrite-engine / refine-provider /)
 * dictation-capture), all used with `as unknown as LlmRuntime` for conversion. The cost of conversion is
 * There are no machine constraints between the doppelganger and the real interface: `LlmResult` Later, `citations` emerged.
 * `searched` and `LlmIdentity` have grown to `capabilities`, but none of the four replacements have kept up.
 * And all the test cases passed successfully—the fields that are read in production by the code under test do not exist at all in the tests.
 *
 * This dummy **is not strongly convertible**: it is declared as `LlmRuntime`. If the interface is changed here, the compilation will fail immediately.
 * This is the lowest version of the type layer where 'fake' must run under the same set of contracts as the real implementation, as mentioned in the verification rules.
 */

export interface FakeLlmResponse {
  readonly text?: string;
  readonly finishReason?: LlmResult['finishReason'];
  readonly usage?: LlmUsage;
  readonly toolCalls?: LlmResult['toolCalls'];
}

export interface FakeLlmRuntimeOptions {
  readonly provider?: LlmProvider;
  readonly model?: string;
  readonly capabilities?: Partial<LlmCapabilities>;
  /** Response to `generate` each time; the function can be determined based on the request. */
  readonly respond?: (request: LlmRequest) => FakeLlmResponse | Promise<FakeLlmResponse>;
}

export interface FakeLlmRuntime extends LlmRuntime {
  /** All received requests, in order. Assert that the prompt is read during assembly, rather than mocking one layer again. */
  readonly requests: LlmRequest[];
}

function completeResult(partial: FakeLlmResponse): LlmResult {
  return {
    text: partial.text ?? '',
    toolCalls: partial.toolCalls ?? [],
    finishReason: partial.finishReason ?? 'stop',
    usage: partial.usage ?? {},
    // The substitute without search is empty: The actual implementation derives only from the web citation, not from the call parameters.
    citations: [],
    searched: false,
  };
}

export function createFakeLlmRuntime(options: FakeLlmRuntimeOptions = {}): FakeLlmRuntime {
  const requests: LlmRequest[] = [];
  const identity: LlmIdentity = {
    provider: options.provider ?? 'bailian',
    model: options.model ?? 'fake-model',
    capabilities: { search: false, vision: false, ...options.capabilities },
  };

  return {
    identity,
    requests,
    async generate(request: LlmRequest): Promise<LlmResult> {
      requests.push(request);
      return completeResult(await (options.respond?.(request) ?? {}));
    },
    async *stream(request: LlmRequest): AsyncIterable<LlmStreamEvent> {
      requests.push(request);
      const result = completeResult(await (options.respond?.(request) ?? {}));
      if (result.text) yield { type: 'text_delta', text: result.text };
      // The event sequence is defined by the contract: usage occurs before finish, and finish occurs exactly once at the end.
      yield { type: 'usage', usage: result.usage };
      yield {
        type: 'finish',
        finishReason: result.finishReason,
        citations: result.citations,
        searched: result.searched,
      };
    },
  };
}
