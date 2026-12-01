#!/usr/bin/env node
/**
 * Deterministic synthesis of three task feedback tones (Pressay sonic feedback v11).
 *
 * Generated solely by a mathematical oscillator, without any external sampling or generative audio models; the same script always produces the same byte.
 * The sound specifications are aligned with the actual measurements of Wispr Flow’s default tone characteristics, including pitch, components, envelope, duration, and peaks.
 * Do not copy its audio file. The three receipts are clearly distinguished from each other (product constitutional "prompt sound"):
 * Ready-to-speak: A low-frequency pad followed by a light tap of an A4 note, with a rapid decay followed by a weak tail that lasts for a while, matching the tone of the bass.
 *   Play when the microphone is truly audible (`T_speak`), with a audible duration of approximately 100 ms.
 * - Completed refinement-complete: The reverse of the ready tone—after the A4 light pad, a deep "dong" at approximately 293 Hz.
 *   A weak sound remains for about 100 ms after a short impact, followed by a trembling ending.
 * - Need to handle attention-required: A4 and E5 firing simultaneously, producing a fifth note with a smooth decay of approximately 300 ms.
 *
 * Usage: node scripts/synthesize-feedback-sounds.mjs [output directory]
 * Defaulted to writing in src/renderer/audio/sounds/, and printed the duration of each file along with the SHA-256 hash for listing and testing purposes.
 */
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SAMPLE_RATE = 48_000;
const CHANNELS = 2;
/** Final rising cosine, ensuring the file is accurately zeroed out at the end. */
const RELEASE_MS = 12;

/**
 * Weight:
 * hz: sine frequency; gain: relative amplitude; phase: initial phase.
 * - startMs, attackMs, holdMs: Starting point, cosine increase starting point, peak hold;
 * - decay: Multi-segment exponential decay [Proportion, Time Constant ms], with the sum of proportions equal to 1;
 * - releaseAtMs, releaseMs: Multiply by an exponential decay from that moment onward;
 * am: Amplitude Modulation, Modulation Frequency Hz, Depth
 * pan: Left, right channel gain.
 */
const SOUNDS = {
  'ready-to-speak.wav': {
    durationMs: 180,
    peakDbfs: -16.3,
    partials: [
      // Nibbing: 304 Hz, onset at 4 ms, decay with τ=7 ms.
      { hz: 304, gain: 0.085, startMs: 0, attackMs: 4, decay: [[1, 7]] },
      // Main note: At the moment of firing, there is a beat between 442 Hz and 427 Hz. The main note then continues with a weak tail lasting for τ=40 ms.
      {
        hz: 442,
        gain: 1,
        startMs: 24,
        attackMs: 4,
        decay: [
          [0.97, 8],
          [0.03, 40],
        ],
      },
      { hz: 427, gain: 0.5, startMs: 24, attackMs: 4, phase: 0.7, decay: [[1, 8]] },
      // Firing transient.
      { hz: 540, gain: 0.2, startMs: 24, attackMs: 3, decay: [[1, 4]] },
      { hz: 587, gain: 0.14, startMs: 24, attackMs: 3, decay: [[1, 4]] },
      // Backbeat: Sounds weaker than the main tone, creating a "vibration" effect.
      { hz: 294, gain: 0.017, startMs: 34, attackMs: 10, phase: 1.3, decay: [[1, 50]] },
    ],
  },
  'refinement-complete.wav': {
    durationMs: 220,
    peakDbfs: -16.6,
    partials: [
      // Light pad: 442 Hz, decaying from fast to slow before the main impact.
      {
        hz: 442,
        gain: 0.15,
        startMs: 0,
        attackMs: 5,
        decay: [
          [0.8, 4],
          [0.2, 30],
        ],
      },
      // Main strike: A deep firing at approximately 293 Hz, followed by a short hold before quickly transitioning to a weak sound platform, with a 27.5 Hz vibration on the platform.
      {
        hz: 293,
        gain: 1,
        startMs: 40,
        attackMs: 3,
        holdMs: 3,
        decay: [
          [0.97, 4],
          [0.03, 150],
        ],
        releaseAtMs: 140,
        releaseMs: 40,
        am: [27.5, 0.12],
      },
      // Firing transient.
      { hz: 440, gain: 0.25, startMs: 40, attackMs: 2, decay: [[1, 4]] },
      { hz: 176, gain: 0.3, startMs: 40, attackMs: 2, decay: [[1, 3]] },
    ],
  },
  'attention-required.wav': {
    durationMs: 470,
    peakDbfs: -12.2,
    partials: [
      // A4 and E5 simultaneously firing a fifth harmony: decays at τ≈70 ms, followed by an acceleration and ending after approximately 120 ms.
      {
        hz: 439.5,
        gain: 1,
        startMs: 0,
        attackMs: 3,
        decay: [[1, 66]],
        releaseAtMs: 120,
        releaseMs: 110,
      },
      {
        hz: 659.5,
        gain: 0.9,
        startMs: 0,
        attackMs: 3,
        phase: 0.9,
        decay: [[1, 65]],
        releaseAtMs: 100,
        releaseMs: 80,
      },
      { hz: 330, gain: 0.02, startMs: 0, attackMs: 3, phase: 0.4, decay: [[1, 60]] },
      // Left channel E5 residual noise, right channel octave lower residual noise, making the ending unsatisfactory.
      {
        hz: 659.5,
        gain: 0.017,
        startMs: 150,
        attackMs: 50,
        holdMs: 100,
        decay: [[1, 20]],
        pan: [1, 0.08],
      },
      {
        hz: 330,
        gain: 0.003,
        startMs: 150,
        attackMs: 50,
        holdMs: 100,
        decay: [[1, 20]],
        pan: [0.05, 1],
      },
    ],
  },
};

/** Hypercosine: t ≤ 0 is 0, t ≥ width is 1. */
const rise = (t, width) =>
  t <= 0 ? 0 : t >= width ? 1 : 0.5 - 0.5 * Math.cos((Math.PI * t) / width);

function envelope(partial, ms) {
  const since = ms - partial.startMs;
  if (since < 0) return 0;
  const attack = partial.attackMs ?? 0;
  const hold = partial.holdMs ?? 0;
  const decaying = Math.max(0, since - attack - hold);
  let value = 0;
  for (const [share, tau] of partial.decay) value += share * Math.exp(-decaying / tau);
  value *= attack > 0 ? rise(since, attack) : 1;
  if (partial.releaseAtMs !== undefined && ms > partial.releaseAtMs) {
    value *= Math.exp(-(ms - partial.releaseAtMs) / partial.releaseMs);
  }
  return value;
}

function render({ durationMs, peakDbfs, partials }) {
  const frames = (SAMPLE_RATE * durationMs) / 1_000;
  const left = new Float64Array(frames);
  const right = new Float64Array(frames);
  for (let index = 0; index < frames; index += 1) {
    const t = index / SAMPLE_RATE;
    const ms = t * 1_000;
    const fade = rise(durationMs - ms, RELEASE_MS);
    for (const partial of partials) {
      const env = envelope(partial, ms);
      if (env === 0) continue;
      const am = partial.am ? 1 + partial.am[1] * Math.sin(2 * Math.PI * partial.am[0] * t) : 1;
      const value =
        partial.gain *
        env *
        am *
        Math.sin(2 * Math.PI * partial.hz * t + (partial.phase ?? 0)) *
        fade;
      const [panLeft, panRight] = partial.pan ?? [1, 1];
      left[index] += value * panLeft;
      right[index] += value * panRight;
    }
  }
  let peak = 0;
  for (let index = 0; index < frames; index += 1)
    peak = Math.max(peak, Math.abs(left[index]), Math.abs(right[index]));
  const scale = 10 ** (peakDbfs / 20) / peak;

  const dataBytes = frames * CHANNELS * 2;
  const wav = Buffer.alloc(44 + dataBytes);
  wav.write('RIFF', 0, 'ascii');
  wav.writeUInt32LE(36 + dataBytes, 4);
  wav.write('WAVE', 8, 'ascii');
  wav.write('fmt ', 12, 'ascii');
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(CHANNELS, 22);
  wav.writeUInt32LE(SAMPLE_RATE, 24);
  wav.writeUInt32LE(SAMPLE_RATE * CHANNELS * 2, 28);
  wav.writeUInt16LE(CHANNELS * 2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36, 'ascii');
  wav.writeUInt32LE(dataBytes, 40);
  const toInt16 = (value) =>
    Math.max(-32_768, Math.min(32_767, Math.round(value * scale * 32_767)));
  for (let index = 0; index < frames; index += 1) {
    wav.writeInt16LE(toInt16(left[index]), 44 + index * 4);
    wav.writeInt16LE(toInt16(right[index]), 44 + index * 4 + 2);
  }
  return wav;
}

/** File name to duration (ms), for verification with test cases. */
export const FEEDBACK_SOUND_DURATIONS = Object.fromEntries(
  Object.entries(SOUNDS).map(([name, sound]) => [name, sound.durationMs]),
);

/** WAV bytes of synthesized specified reply sound (48 kHz, stereo, 16-bit PCM). */
export function synthesizeFeedbackSound(name) {
  const sound = SOUNDS[name];
  if (!sound) throw new Error(`未知提示音：${name}`);
  return render(sound);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const directory =
    process.argv[2] ?? fileURLToPath(new URL('../src/renderer/audio/sounds/', import.meta.url));
  for (const name of Object.keys(SOUNDS)) {
    const wav = synthesizeFeedbackSound(name);
    writeFileSync(join(directory, name), wav);
    console.log(
      `${name}\t${SOUNDS[name].durationMs} ms\tsha256 ${createHash('sha256').update(wav).digest('hex')}`,
    );
  }
}
