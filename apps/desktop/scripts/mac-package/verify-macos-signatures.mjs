import { spawnSync } from 'node:child_process';
import { signingInput } from '../../../../scripts/toolchain/scripts/store-release/signing-inputs.mjs';

/** System trust check for the final product; release is blocked if any command fails. */
export function verifyMacosSignatures({
  appPath,
  dmgPath,
  run = runCommand,
  teamId = signingInput('APPLE_TEAM_ID'),
}) {
  const evidence = [];
  function check(label, command, args) {
    const result = run(command, args);
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
    if (result.error || result.status !== 0) {
      throw new Error(`${label}失败（exit=${String(result.status)}）：${output}`, {
        cause: result.error,
      });
    }
    evidence.push({ label, output });
    return output;
  }

  for (const [kind, artifact] of [
    ['App', appPath],
    ['DMG', dmgPath],
  ]) {
    check(`${kind} 签名完整性`, 'codesign', [
      '--verify',
      '--strict',
      ...(kind === 'App' ? ['--deep'] : []),
      '--verbose=2',
      artifact,
    ]);
    const identity = check(`${kind} 签名身份`, 'codesign', ['--display', '--verbose=4', artifact]);
    if (!identity.split(/\r?\n/u).includes(`TeamIdentifier=${teamId}`)) {
      throw new Error(`${kind} 签名不属于配置的发布团队`);
    }
    check(`${kind} 公证票据`, 'xcrun', ['stapler', 'validate', artifact]);
    const assessment = check(`${kind} Gatekeeper`, 'spctl', [
      '--assess',
      '--verbose=4',
      '--type',
      kind === 'App' ? 'execute' : 'open',
      ...(kind === 'DMG' ? ['--context', 'context:primary-signature'] : []),
      artifact,
    ]);
    if (!/^source=Notarized Developer ID$/mu.test(assessment)) {
      throw new Error(`${kind} Gatekeeper 未确认 Notarized Developer ID：${assessment}`);
    }
  }
  return evidence;
}

function runCommand(command, args) {
  return spawnSync(command, args, { encoding: 'utf8', timeout: 120_000 });
}
