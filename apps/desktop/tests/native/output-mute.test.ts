import { expect, it } from 'vitest';
import { canRun, nativePlatforms, withProbe } from './native-probe.js';

// Each line records the final mute bit and the number of writes to that endpoint.
for (const platform of nativePlatforms) {
  it.runIf(canRun(platform))(
    platform + ' restores only owned output changes across device switches',
    () => {
      withProbe(
        platform,
        {
          swift: ['DictationOutputMute'],
          fixture: 'tests/host/macos/fixtures/dictation-output-mute/main.swift',
          project: 'tests/host/windows/OutputMute.Tests.csproj',
        },
        (run) => {
          for (const [steps, status, first, second] of [
            ['visit0 visit1 visit0', 'ok', '0 2', '0 2'],
            ['mute0 visit0 unmute0 visit1 visit0', 'ok', '0 0', '0 2'],
            ['visit0 visit1 unmute0 mute0 visit0', 'ok', '1 1', '0 2'],
            ['fail0 visit0 recover0 visit0', 'ok', '0 3', '0 0'],
            ['visit0 visit1 fail0', 'failed', '1 2', '0 2'],
          ] as const) {
            expect(
              run(['shared', ...steps.split(' ')])
                .trim()
                .split(/\r?\n/u),
              steps,
            ).toEqual([status, first, second, 'shared']);
          }
        },
      );
    },
  );
}
