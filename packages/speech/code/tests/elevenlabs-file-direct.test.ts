import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { getDirectFileSpeechFromEnv } from '../src/file-server-entry.js';
import { transcribeFileWithGrant, type SpeechFileGrant } from '../src/file-client-node-entry.js';

const grant: SpeechFileGrant = {
  version: 1,
  provider: 'elevenlabs',
  model: 'scribe_v2',
  region: 'us',
  credentialSecret: 'single-use',
  expiresAt: new Date(Date.now() + 900_000).toISOString(),
};
function ogg(seconds = 1) {
  return seconds === 0
    ? Buffer.alloc(0)
    : readFileSync(new URL(`./fixtures/ogg-opus/${seconds}.ogg`, import.meta.url));
}
describe('ElevenLabs scribe_v2 整文件直传', () => {
  it('后端只用独立 Key 签发 batch token，长期 Key 不在 grant 内', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(Response.json({ token: 'single-use' }));
    const started = Date.now();
    const runtime = getDirectFileSpeechFromEnv({
      env: { DF_SPEECH_FILE_PROVIDER: 'elevenlabs', DF_SPEECH_FILE_API_KEY: 'dedicated' },
      fetch,
    });
    const result = await runtime.issueGrant();
    expect(result).toMatchObject({
      provider: 'elevenlabs',
      model: 'scribe_v2',
      region: 'us',
      credentialSecret: 'single-use',
    });
    expect(result).not.toHaveProperty('endpoint');
    expect(Date.parse(result.expiresAt)).toBeGreaterThanOrEqual(started + 900_000);
    expect(fetch).toHaveBeenCalledWith(
      'https://api.elevenlabs.io/v1/single-use-token/batch_scribe',
      expect.objectContaining({
        method: 'POST',
        headers: { 'xi-api-key': 'dedicated' },
        redirect: 'error',
      }),
    );
    expect(JSON.stringify(result)).not.toContain('dedicated');
  });
  it('二十分钟 Ogg/Opus 原样提交一次，token 与文件分离，不借用 API Key', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(
        Response.json(
          { text: '完整长语音', words: [{ end: 1 }] },
          { headers: { 'request-id': 'actual-id' } },
        ),
      );
    const audio = ogg(1200);
    const result = await transcribeFileWithGrant({
      grant,
      audio,
      fetch,
      languageHints: ['zh-CN', 'en-US'],
      context: {
        terms: ['SampleProduct', 'SampleProduct', '<bad>', 'a '.repeat(6), '长'.repeat(50)],
        description: '不映射到整理字段',
      },
    });
    expect(result).toEqual({
      provider: 'elevenlabs',
      requestId: 'actual-id',
      text: '完整长语音',
      usage: {},
    });
    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe('https://api.elevenlabs.io/v1/speech-to-text?token=single-use');
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' });
    expect(init?.headers).toBeUndefined();
    const form = init!.body as FormData;
    expect(Buffer.from(await (form.get('file') as File).arrayBuffer()).equals(audio)).toBe(true);
    expect(form.get('file')).toMatchObject({ name: 'recording.ogg', type: 'audio/ogg' });
    expect(Object.fromEntries([...form].filter(([key]) => key !== 'file'))).toEqual({
      model_id: 'scribe_v2',
      webhook: 'false',
      diarize: 'false',
      tag_audio_events: 'false',
      timestamps_granularity: 'none',
      keyterms: 'SampleProduct',
    });
  });
  it.each([0, 0.05])('拒绝 %s 秒音频而不出网', async (seconds) => {
    const fetch = vi.fn();
    await expect(
      transcribeFileWithGrant({ grant, audio: ogg(seconds), fetch }),
    ).rejects.toMatchObject({ createOutcome: 'not_submitted' });
    expect(fetch).not.toHaveBeenCalled();
  });
  it('超过SampleProduct的二十分钟仍可直传，产品时长预算不属于供应商入口', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(Response.json({ text: '长录音' }));
    await expect(
      transcribeFileWithGrant({ grant, audio: ogg(1201), fetch }),
    ).resolves.toMatchObject({ text: '长录音' });
    expect(fetch).toHaveBeenCalledOnce();
  });
  it.each(['stereo-48k-cbr-96k', 'mono-24k-vbr-48k', 'three-channel-48k-vbr-128k'])(
    '接受供应商支持的编码文件，不套用SampleProduct录音参数：%s',
    async (fixture) => {
      const audio = readFileSync(new URL(`./fixtures/ogg-opus/${fixture}.ogg`, import.meta.url));
      const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ text: '' }));
      await transcribeFileWithGrant({ grant, audio, fetch });
      expect(fetch).toHaveBeenCalledOnce();
      const form = fetch.mock.calls[0]![1]!.body as FormData;
      expect(Buffer.from(await (form.get('file') as File).arrayBuffer())).toEqual(audio);
    },
  );
  it('单个语言映射且词典最多100项，空文字也是成功', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ text: '' }));
    expect(
      await transcribeFileWithGrant({
        grant,
        audio: ogg(),
        fetch,
        languageHints: ['en-US'],
        context: { terms: Array.from({ length: 110 }, (_, i) => `term${i}`) },
      }),
    ).toEqual({ provider: 'elevenlabs', text: '', usage: {} });
    const form = fetch.mock.calls[0]![1]!.body as FormData;
    expect(form.getAll('keyterms')).toHaveLength(100);
    expect(form.get('language_code')).toBe('en');
  });
  it.each([
    { endpoint: 'https://evil.example/audio' },
    { region: 'cn' },
    { model: 'scribe_v2_realtime' },
    { expiresAt: '2020-01-01T00:00:00Z' },
  ])('非法授权不出网：%j', async (changed) => {
    const fetch = vi.fn();
    await expect(
      transcribeFileWithGrant({
        grant: { ...grant, ...changed } as SpeechFileGrant,
        audio: ogg(),
        fetch,
      }),
    ).rejects.toMatchObject({ createOutcome: 'not_submitted' });
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each([429, 422, 500])('HTTP %s 不重试或暴露供应商正文', async (status) => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response('secret-token', { status }));
    await expect(transcribeFileWithGrant({ grant, audio: ogg(), fetch })).rejects.toMatchObject({
      createOutcome: status === 500 ? 'unknown' : 'rejected',
    });
    expect(fetch).toHaveBeenCalledOnce();
  });
  it.each([null, { text: 12 }, { message: 'accepted', request_id: 'async' }])(
    '缺失最终文字不伪装成功：%j',
    async (body) => {
      const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(body));
      await expect(transcribeFileWithGrant({ grant, audio: ogg(), fetch })).rejects.toMatchObject({
        code: 'create_unknown',
        createOutcome: 'unknown',
      });
    },
  );
  it('网络异常包含 token 时仍只抛出净化错误', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockRejectedValue(new Error(`secret ${grant.credentialSecret}`));
    await expect(transcribeFileWithGrant({ grant, audio: ogg(), fetch })).rejects.toMatchObject({
      code: 'create_unknown',
      message: '文件识别结果未知',
    });
    expect(fetch).toHaveBeenCalledOnce();
  });
  it.each([
    { DF_SPEECH_FILE_REGION: 'cn' },
    { DF_SPEECH_FILE_MODEL: 'scribe_v2_realtime' },
    { DF_SPEECH_FILE_API_KEY: '' },
  ])('拒绝错误配置且不使用文本Key：%j', (changed) => {
    expect(() =>
      getDirectFileSpeechFromEnv({
        env: {
          DF_SPEECH_FILE_PROVIDER: 'elevenlabs',
          DF_SPEECH_FILE_API_KEY: 'file',
          DF_LLM_API_KEY: 'llm',
          ...changed,
        },
      }),
    ).toThrow(expect.objectContaining({ code: 'invalid_config' }));
  });
});
