import type { Page } from '@playwright/test';

/**
 * Ensure that the actual getUserMedia → AnalyserNode link on the bootstrap page produces a definite non-muted level.
 * Only the input sample is fixed; permissions, devices, AudioContext, or the page state machine are not replaced.
 */
export async function installDeterministicMicrophoneLevel(page: Page): Promise<void> {
  await page.evaluate(() => {
    const original = AnalyserNode.prototype.getFloatTimeDomainData;
    const state = window as unknown as { __pressayE2eAnalyserInstalled?: boolean };
    if (state.__pressayE2eAnalyserInstalled) return;
    state.__pressayE2eAnalyserInstalled = true;
    AnalyserNode.prototype.getFloatTimeDomainData = function getFloatTimeDomainData(
      array: Float32Array<ArrayBuffer>,
    ): void {
      original.call(this, array);
      array.fill(0.125);
    };
  });
}

/**
 * Tart's no-graphics aircraft does not output an audio clock, while Chromium's fake microphone can be activated.
 * `AudioWorkletNode` However, it does not receive samples naturally. No AudioChannel or IPC is replaced here: only held.
 * The real nodes it creates perform deterministic sampling and sealing of receipts at the message port; the processor itself has additional behavior tests.
 */
export async function installDeterministicAudioClock(page: Page): Promise<void> {
  await page.evaluate(() => {
    const state = window as unknown as {
      __pressayE2eProcessor?: AudioWorkletNode;
      __pressayE2eAudioClockInstalled?: boolean;
    };
    if (state.__pressayE2eAudioClockInstalled) return;
    state.__pressayE2eAudioClockInstalled = true;
    const Original = window.AudioWorkletNode;
    window.AudioWorkletNode = class extends Original {
      constructor(context: BaseAudioContext, name: string, options?: AudioWorkletNodeOptions) {
        super(context, name, options);
        if (name !== 'pressay-capture') return;
        state.__pressayE2eProcessor = this;
        const close = this.port.close.bind(this.port);
        this.port.close = () => {
          if (state.__pressayE2eProcessor === this) delete state.__pressayE2eProcessor;
          close();
        };
        const postMessage = this.port.postMessage.bind(this.port);
        this.port.postMessage = (data: { type: string }) => {
          postMessage(data);
          if (data.type === 'seal')
            queueMicrotask(() =>
              this.port.dispatchEvent(new MessageEvent('message', { data: { type: 'sealed' } })),
            );
        };
      }
    };
  });
}

export interface DeterministicAudioClockAdvance {
  readonly sampleRate: number;
  readonly tickCount: number;
}

/**
 * Input to the real processor is just enough to produce a 128-sample block of two 20ms PCM frames.
 *
 * Cannot stream dozens of frames before the ready connection: This would exceed the pre-ready bounded queue set by the product itself.
 * The detected value is only correct for fail-closed, not for the audio link.
 */
export async function advanceDeterministicAudioClock(
  page: Page,
): Promise<DeterministicAudioClockAdvance> {
  await page.waitForFunction(() =>
    Boolean(
      (window as unknown as { __pressayE2eProcessor?: AudioWorkletNode }).__pressayE2eProcessor,
    ),
  );
  return page.evaluate(() => {
    const processor = (window as unknown as { __pressayE2eProcessor: AudioWorkletNode })
      .__pressayE2eProcessor;
    const samples = new Float32Array(128).fill(0.125);
    const sampleRate = processor.context.sampleRate;
    // Two 16 kHz / 20ms output frames; an additional block covers the last sample retained by linear resampling.
    const tickCount = Math.ceil(((sampleRate / 16_000) * 640) / samples.length) + 1;
    for (let index = 0; index < tickCount; index += 1) {
      processor.port.dispatchEvent(
        new MessageEvent('message', {
          data: {
            type: 'samples',
            samples,
            startFrame: Math.floor(processor.context.currentTime * sampleRate),
          },
        }),
      );
    }
    return { sampleRate, tickCount };
  });
}
