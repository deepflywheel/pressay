import { once } from 'node:events';
import { createServer, type ServerHttp2Stream, type ServerHttp2Session } from 'node:http2';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Sdk from '@aws-sdk/client-bedrock-runtime';
import { createBedrockAdapter } from '../src/providers/bedrock.js';

// Only point the actual SDK to the local provider, retaining the transmission configuration used by the adapter.
const fixture = vi.hoisted(() => ({ endpoint: '', clients: [] as Sdk.BedrockRuntimeClient[] }));
vi.mock('@aws-sdk/client-bedrock-runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof Sdk>();
  return {
    ...actual,
    BedrockRuntimeClient: class extends actual.BedrockRuntimeClient {
      constructor(config: Sdk.BedrockRuntimeClientConfig) {
        super({
          ...config,
          endpoint: fixture.endpoint,
          credentials: { accessKeyId: 'local-test', secretAccessKey: 'local-test' },
        });
        fixture.clients.push(this);
      }
    },
  };
});

const response = {
  output: { message: { role: 'assistant', content: [{ text: 'OK' }] } },
  stopReason: 'end_turn',
  usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
};
const request = (text = 'OK') => ({ messages: [{ role: 'user' as const, content: text }] });
const adapter = () =>
  createBedrockAdapter({ region: 'us-west-2', model: 'us.openai.gpt-6-sol', timeoutMs: 5_000 });
const reply = (stream: ServerHttp2Stream) => {
  stream.respond({ ':status': 200, 'content-type': 'application/json' });
  stream.end(JSON.stringify(response));
};

describe('Bedrock HTTP/2 连接生命周期', () => {
  let server: ReturnType<typeof createServer>;
  let sessions: ServerHttp2Session[];
  let requests: number;
  let handle: (stream: ServerHttp2Stream, text: string) => void | Promise<void>;

  beforeEach(async () => {
    sessions = [];
    requests = 0;
    handle = reply;
    server = createServer();
    server.on('session', (session) => sessions.push(session));
    server.on('stream', async (stream) => {
      stream.on('error', () => {}); // When a request is canceled, it is expected that the provider side receives an RST_STREAM.
      const chunks: Buffer[] = [];
      for await (const chunk of stream) chunks.push(Buffer.from(chunk));
      requests++;
      const body = JSON.parse(Buffer.concat(chunks).toString());
      await handle(stream, body.messages[0].content[0].text);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected derived TCP port');
    fixture.endpoint = `http://127.0.0.1:${address.port}`;
  });
  afterEach(async () => {
    for (const client of fixture.clients.splice(0)) client.destroy();
    for (const session of sessions) session.destroy();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });

  it('连续与并发成稿请求复用一个真实连接', async () => {
    const runtime = adapter();
    expect((await runtime.generate(request())).text).toBe('OK');
    expect((await runtime.generate(request())).text).toBe('OK');
    const results = await Promise.all([runtime.generate(request()), runtime.generate(request())]);
    expect(results.map((result) => result.text)).toEqual(['OK', 'OK']);
    expect(requests).toBe(4);
    expect(sessions).toHaveLength(1);
  });

  it('取消一条请求不影响同连接的另一条在途请求和后续调用', async () => {
    const enteredA = Promise.withResolvers<void>(),
      enteredB = Promise.withResolvers<void>();
    let pendingB: ServerHttp2Stream;
    handle = (stream, text) => {
      if (text === 'hold-a') {
        enteredA.resolve();
        return;
      }
      if (text === 'hold-b') {
        pendingB = stream;
        enteredB.resolve();
        return;
      }
      reply(stream);
    };
    const runtime = adapter(),
      controller = new AbortController();
    const cancelled = expect(
      runtime.generate({ ...request('hold-a'), signal: controller.signal }),
    ).rejects.toMatchObject({ code: 'aborted' });
    await enteredA.promise;
    const survivor = runtime.generate(request('hold-b'));
    await enteredB.promise;
    controller.abort();
    await cancelled;
    reply(pendingB!);
    expect((await survivor).text).toBe('OK');
    expect((await runtime.generate(request())).text).toBe('OK');
    expect(requests).toBe(3);
    expect(sessions).toHaveLength(1);
  });

  it('服务器关闭会话后下一次请求重建连接，失败请求不会隐式重试', async () => {
    const runtime = adapter();
    await runtime.generate(request());
    const closed = once(sessions[0]!, 'close');
    sessions[0]!.goaway();
    sessions[0]!.close();
    await closed;
    await nextTurn();
    expect((await runtime.generate(request())).text).toBe('OK');
    expect(sessions).toHaveLength(2);
    handle = (stream) => {
      stream.respond({
        ':status': 503,
        'content-type': 'application/json',
        'x-amzn-errortype': 'ServiceUnavailableException',
      });
      stream.end(JSON.stringify({ message: 'local provider unavailable' }));
    };
    await expect(runtime.generate(request())).rejects.toMatchObject({
      code: 'unavailable',
      diagnostics: { sdkAttempts: 1, sdkRetryDelayMs: 0 },
    });
    expect(requests).toBe(3);
    handle = reply;
    expect((await runtime.generate(request())).text).toBe('OK');
    expect(requests).toBe(4);
    expect(sessions).toHaveLength(2);
  });

  it('同一生产客户端仍能消费真实 AWS EventStream 帧并继续普通调用', async () => {
    handle = async (stream) => {
      const events = [
        ['contentBlockDelta', { contentBlockIndex: 0, delta: { text: 'OK' } }],
        ['messageStop', { stopReason: 'end_turn' }],
        ['metadata', { usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } }],
      ] as const;
      const messages = (async function* () {
        for (const [type, body] of events)
          yield {
            headers: {
              ':message-type': { type: 'string' as const, value: 'event' },
              ':event-type': { type: 'string' as const, value: type },
              ':content-type': { type: 'string' as const, value: 'application/json' },
            },
            body: Buffer.from(JSON.stringify(body)),
          };
      })();
      stream.respond({ ':status': 200, 'content-type': 'application/vnd.amazon.eventstream' });
      for await (const bytes of fixture.clients[0]!.config.eventStreamMarshaller.serialize(
        messages,
        (event) => event,
      )) {
        stream.write(bytes);
      }
      stream.end();
    };
    const runtime = adapter(),
      events = [];
    for await (const event of runtime.stream(request())) events.push(event);
    expect(events).toContainEqual({ type: 'text_delta', text: 'OK' });
    expect(events).toContainEqual({
      type: 'finish',
      finishReason: 'stop',
      citations: [],
      searched: false,
    });
    expect(events).toContainEqual({
      type: 'usage',
      usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
    });
    handle = reply;
    expect((await runtime.generate(request())).text).toBe('OK');
    expect(requests).toBe(2);
  });

  it('连接中断只使当前调用失败一次，后续调用能重新连接', async () => {
    const runtime = adapter();
    handle = (stream) => stream.session!.destroy();
    await expect(runtime.generate(request())).rejects.toMatchObject({ code: 'unavailable' });
    expect(requests).toBe(1);
    await nextTurn();
    handle = reply;
    expect((await runtime.generate(request())).text).toBe('OK');
    expect(requests).toBe(2);
    expect(sessions).toHaveLength(2);
  });
});
