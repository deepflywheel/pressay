import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { getDirectFileSpeechFromEnv } from '../src/file-server-entry.js';
import { transcribeFileWithGrant, type SpeechFileGrant } from '../src/file-client-node-entry.js';

const grant: SpeechFileGrant = {
  version: 1,
  provider: 'bailian',
  model: 'qwen-audio-3.0-asr-flash',
  region: 'cn',
  credentialSecret: 'temporary',
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
};
function ogg(seconds = 1) {
  return seconds === 0
    ? Buffer.alloc(0)
    : readFileSync(new URL(`./fixtures/ogg-opus/${seconds}.ogg`, import.meta.url));
}
describe('百炼文件直传', () => {
  it.each(['cn', 'intl'] as const)(
    '只用独立父 Key 在 %s 签发60秒临时凭据，不携带音频或端点',
    async (region) => {
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValue(
          Response.json({ token: 'temporary', expires_at: Math.floor(Date.now() / 1000) + 60 }),
        );
      const runtime = getDirectFileSpeechFromEnv({
        env: {
          DF_SPEECH_FILE_PROVIDER: 'bailian',
          DF_SPEECH_FILE_REGION: region,
          DF_SPEECH_FILE_API_KEY: 'dedicated',
        },
        fetch,
      });
      const issued = await runtime.issueGrant();
      expect(issued).toMatchObject({ model: grant.model, region, credentialSecret: 'temporary' });
      expect(issued).not.toHaveProperty('endpoint');
      const host = region === 'cn' ? 'dashscope.aliyuncs.com' : 'dashscope-intl.aliyuncs.com';
      expect(fetch).toHaveBeenCalledWith(
        `https://${host}/api/v1/tokens?expire_in_seconds=60`,
        expect.objectContaining({
          headers: { authorization: 'Bearer dedicated' },
          redirect: 'error',
        }),
      );
      expect(() =>
        getDirectFileSpeechFromEnv({
          env: { DF_SPEECH_FILE_PROVIDER: 'bailian', DF_SPEECH_PROVIDER_API_KEY: 'wrong' },
        }),
      ).toThrow();
    },
  );
  it.each(['cn', 'intl'] as const)(
    '按 %s 推导百炼端点，使用完整text及真实usage，不取末句或末词时长',
    async (region) => {
      const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
        Response.json({
          request_id: 'r',
          output: { text: '整段文字', sentence: { text: '末句', end_time: 150 } },
          usage: { duration: 1 },
        }),
      );
      const result = await transcribeFileWithGrant({
        grant: { ...grant, region },
        audio: ogg(),
        context: { terms: ['SampleProduct'], description: '术语' },
        languageHints: ['zh-CN', 'en-US'],
        fetch,
      });
      expect(result).toEqual({
        provider: 'bailian',
        requestId: 'r',
        text: '整段文字',
        usage: { audioDurationMs: 1000 },
      });
      const [url, init] = fetch.mock.calls[0]!;
      const host = region === 'cn' ? 'dashscope.aliyuncs.com' : 'dashscope-intl.aliyuncs.com';
      expect(url).toBe(`https://${host}/api/v1/services/aigc/multimodal-generation/generation`);
      expect(init).toMatchObject({ redirect: 'error', method: 'POST' });
      expect(JSON.parse(String(init!.body))).toMatchObject({
        model: grant.model,
        input: {
          messages: [
            { role: 'user', content: [{ type: 'input_text', text: '术语' }] },
            {
              role: 'user',
              content: [
                {
                  type: 'input_audio',
                  input_audio: { data: `data:audio/ogg;base64,${ogg().toString('base64')}` },
                },
              ],
            },
          ],
        },
        parameters: {
          format: 'opus',
          vocabulary: { SampleProduct: 5 },
          language_hints: ['zh', 'en'],
        },
      });
    },
  );
  it.each([301, 0])('拒绝%s秒音频且不出网', async (seconds) => {
    const fetch = vi.fn();
    await expect(
      transcribeFileWithGrant({ grant, audio: ogg(seconds), fetch }),
    ).rejects.toMatchObject({ createOutcome: 'not_submitted' });
    expect(fetch).not.toHaveBeenCalled();
  });
  it('拒绝注入端点、非法供应商模型区域组合与过期授权', async () => {
    const fetch = vi.fn();
    for (const changed of [
      { endpoint: 'https://evil.example/audio' },
      { region: 'us' },
      { model: 'scribe_v2' },
      { expiresAt: '2020-01-01T00:00:00Z' },
    ]) {
      await expect(
        transcribeFileWithGrant({
          grant: { ...grant, ...changed } as SpeechFileGrant,
          audio: ogg(),
          fetch,
        }),
      ).rejects.toMatchObject({ createOutcome: 'not_submitted' });
    }
    expect(fetch).not.toHaveBeenCalled();
  });
  it('响应丢失不重试、不泄漏供应商内容', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new Error('secret/audio'));
    await expect(transcribeFileWithGrant({ grant, audio: ogg(), fetch })).rejects.toMatchObject({
      code: 'create_unknown',
      message: '文件识别结果未知',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('300秒边界接受，空白转录是成功，缺少用量不猜测', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(Response.json({ request_id: 'r', output: { text: '' } }));
    expect(await transcribeFileWithGrant({ grant, audio: ogg(300), fetch })).toMatchObject({
      text: '',
      usage: {},
    });
  });
});

it('VBR压缩后的300秒文件原样上传一次，不按压缩字节推断时长', async () => {
  const audio = ogg(300);
  expect(audio.length).toBeLessThan(300 * 32_000);
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValue(Response.json({ request_id: 'r', output: { text: '完整文字' } }));
  await expect(transcribeFileWithGrant({ grant, audio, fetch })).resolves.toMatchObject({
    text: '完整文字',
  });
  expect(fetch).toHaveBeenCalledOnce();
  const body = JSON.parse(String(fetch.mock.calls[0]![1]!.body));
  const data = body.input.messages[0].content[0].input_audio.data as string;
  expect(data.startsWith('data:audio/ogg;base64,')).toBe(true);
  expect(Buffer.from(data.split(',')[1]!, 'base64')).toEqual(audio);
  expect(body.parameters).toEqual({ format: 'opus' });
});
it('保留百炼允许非空短音频的边界，不引入ElevenLabs的一百毫秒下限', async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValue(Response.json({ request_id: 'r', output: { text: '' } }));
  await expect(transcribeFileWithGrant({ grant, audio: ogg(0.05), fetch })).resolves.toMatchObject({
    text: '',
  });
  expect(fetch).toHaveBeenCalledOnce();
});
it.each(['wav', 'truncated', 'oversized'] as const)(
  '拒绝旧WAV或无效Ogg输入，且不出网：%s',
  async (kind) => {
    const audio =
      kind === 'wav'
        ? Buffer.alloc(32_044)
        : kind === 'truncated'
          ? ogg().subarray(0, -1)
          : Buffer.alloc(10_000_001);
    if (kind === 'wav') {
      audio.write('RIFF');
      audio.writeUInt32LE(audio.length - 8, 4);
      audio.write('WAVEfmt ', 8);
      audio.writeUInt32LE(16, 16);
      audio.writeUInt16LE(1, 20);
      audio.writeUInt16LE(1, 22);
      audio.writeUInt32LE(16000, 24);
      audio.writeUInt32LE(32000, 28);
      audio.writeUInt16LE(2, 32);
      audio.writeUInt16LE(16, 34);
      audio.write('data', 36);
      audio.writeUInt32LE(audio.length - 44, 40);
    }
    const fetch = vi.fn();
    await expect(transcribeFileWithGrant({ grant, audio, fetch })).rejects.toMatchObject({
      code: 'invalid_input',
      createOutcome: 'not_submitted',
    });
    expect(fetch).not.toHaveBeenCalled();
  },
);

it.each(['stereo-48k-cbr-96k', 'mono-24k-vbr-48k', 'three-channel-48k-vbr-128k'])(
  '不增加声道、采样率、码率或VBR限制，省略可选sample_rate：%s',
  async (fixture) => {
    const audio = readFileSync(new URL(`./fixtures/ogg-opus/${fixture}.ogg`, import.meta.url));
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(Response.json({ request_id: 'r', output: { text: '' } }));
    await transcribeFileWithGrant({ grant, audio, fetch });
    expect(fetch).toHaveBeenCalledOnce();
    const body = JSON.parse(String(fetch.mock.calls[0]![1]!.body));
    expect(body.parameters).toEqual({ format: 'opus' });
    const data = body.input.messages[0].content[0].input_audio.data as string;
    expect(Buffer.from(data.split(',')[1]!, 'base64')).toEqual(audio);
  },
);
