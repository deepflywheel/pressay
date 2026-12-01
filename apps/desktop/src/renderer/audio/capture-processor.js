/* global AudioWorkletProcessor, currentFrame, registerProcessor */
/* AudioWorkletGlobalScope: Does not depend on DOM, Node, or renderer state. */
class PressayCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.active = true;
    this.port.onmessage = ({ data }) => {
      if (data.type !== 'seal') return;
      this.active = false;
      // Same-port FIFO: All samples sent previously arrive before the closure receipt.
      this.port.postMessage({ type: 'sealed' });
    };
  }

  process(inputs) {
    if (!this.active) return false;
    const input = inputs[0]?.[0];
    if (input?.length) {
      const samples = input.slice();
      this.port.postMessage({ type: 'samples', samples, startFrame: currentFrame }, [
        samples.buffer,
      ]);
    }
    // Do not write outputs; the speaker side is always muted. Chrome requires true to keep the audio capture node active.
    return true;
  }
}

registerProcessor('pressay-capture', PressayCaptureProcessor);
