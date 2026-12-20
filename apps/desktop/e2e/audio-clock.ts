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
 * Drive the worklet port from a single timeline even when a guest starts
 * producing microphone samples partway through a run. Keep the real capture
 * channel, transport and clock observations.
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
        // A native worklet can continue advancing independently of our test
        // clock. Never mix its frame positions with deterministic batches.
        this.port.addEventListener('message', (event) => {
          if (event.isTrusted && event.data.type === 'samples') event.stopImmediatePropagation();
        });
        Object.defineProperty(context, 'currentTime', {
          configurable: true,
          value: context.currentTime,
        });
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
 * Simulate one completed batch of contiguous frames on a headless guest. The
 * native clock requests on either side keep the real capture pipeline ordered.
 */
export async function advanceDeterministicAudioClock(
  page: Page,
): Promise<DeterministicAudioClockAdvance> {
  await page.waitForFunction(() =>
    Boolean(
      (window as unknown as { __pressayE2eProcessor?: AudioWorkletNode }).__pressayE2eProcessor,
    ),
  );
  return page.evaluate(async () => {
    const { runId } = await window.pressay.voice.getState();
    if (!runId || !(await window.pressay.voice.captureClock(runId))?.capturing)
      throw new Error('Expected an active capture before advancing the audio clock');
    const processor = (window as unknown as { __pressayE2eProcessor: AudioWorkletNode })
      .__pressayE2eProcessor;
    const samples = new Float32Array(128).fill(0.125);
    const sampleRate = processor.context.sampleRate;
    // Cross both the 50 ms live-input threshold and the 40 ms clock refresh.
    const tickCount = Math.ceil((sampleRate * 0.08) / samples.length);
    const startFrame = Math.floor(processor.context.currentTime * sampleRate);
    Object.defineProperty(processor.context, 'currentTime', {
      configurable: true,
      value: (startFrame + tickCount * samples.length) / sampleRate,
    });
    for (let index = 0; index < tickCount; index += 1) {
      processor.port.dispatchEvent(
        new MessageEvent('message', {
          data: {
            type: 'samples',
            samples,
            startFrame: startFrame + index * samples.length,
          },
        }),
      );
    }
    if (!(await window.pressay.voice.captureClock(runId))?.capturing)
      throw new Error('Capture ended while advancing the audio clock');
    return { sampleRate, tickCount };
  });
}
