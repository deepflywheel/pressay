// The original Quality Probe retains the entry point and two-level configuration. Execution, call statistics, and reporting are now unified under the Prompt Probe.
import { main } from './probe.mjs';

main(
  ['--rounds', '1', ...process.argv.slice(2).filter((arg, index) => index !== 0 || arg !== '--')],
  'quality',
).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : '真实模型成稿探针启动失败');
  process.exitCode = 2;
});
