// Reuse the product runtime and shared LLM adapter, sending only synthetic materials; credentials are injected via Server's SOPS ENV.
import assert from 'node:assert/strict';
import { LlmError } from '@deepflywheel/llm';
import { readServerEnvironment } from '../src/config/environment-names.js';
import {
  getFullBailianRuntime,
  getNumberedRefineRuntimes,
} from '../src/integrations/llm/refine-provider.js';

const args = process.argv.slice(2);
const [stage, consent, model = 'qwen3.8-flash'] = args[0] === '--' ? args.slice(1) : args;
assert(
  ['dev', 'prod'].includes(stage ?? '') && consent === '--run',
  '用法：probe:bailian-us <dev|prod> --run [model]；须先注入对应 Server 的 SOPS ENV',
);
assert.equal(
  process.env['NODE_ENV'],
  stage === 'prod' ? 'production' : 'development',
  'ENV 与探针环境不匹配',
);
assert(
  [
    'qwen3.8-max',
    'qwen3.8-flash',
    'qwen3.7-flash',
    'qwen3.7-plus',
    'qwen3.7-max',
    'qwen3.6-flash',
  ].includes(model),
  '探针仅支持已登记的美国 Qwen 文本模型',
);

const started = performance.now();
try {
  const env = readServerEnvironment();
  const numberedProvider = Object.keys(env)
    .filter((key) => /^DF_LLM_[1-9]\d*_PROVIDER$/u.test(key) && env[key] === 'bailian')
    .sort((a, b) => a.length - b.length || a.localeCompare(b))[0];
  // Isolate the selected branch so the probe does not require other model credentials.
  const prefix = numberedProvider?.slice(0, -'PROVIDER'.length);
  const runtime = prefix
    ? getNumberedRefineRuntimes({
        ...Object.fromEntries(Object.entries(env).filter(([key]) => key.startsWith(prefix))),
        NODE_ENV: env.NODE_ENV,
        [`${prefix}MODEL`]: model,
      })?.[0]
    : getFullBailianRuntime({ ...env, DF_LLM_FULL_RACE_BAILIAN_MODEL: model });
  assert(runtime, '缺少百炼配置');
  const result = await runtime.generate({
    messages: [{ role: 'user', content: 'Return only OK.' }],
    maxOutputTokens: 16,
  });
  const valid = result.text.trim() === 'OK' && result.finishReason === 'stop';
  console.log(
    JSON.stringify({
      stage,
      model,
      outcome: valid ? 'succeeded' : 'invalid_response',
      durationMs: Math.round(performance.now() - started),
      usage: result.usage,
    }),
  );
  if (!valid) process.exitCode = 1;
} catch (error) {
  console.log(
    JSON.stringify({
      stage,
      model,
      outcome: 'failed',
      code: error instanceof LlmError ? error.code : 'configuration_or_protocol',
      durationMs: Math.round(performance.now() - started),
    }),
  );
  process.exitCode = 1;
}
