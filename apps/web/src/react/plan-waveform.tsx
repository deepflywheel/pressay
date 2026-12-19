import type { PricingPlan } from '../content/pricing';

// One, two and three pulses, all sharing the same baseline and stroke weight.
const WAVEFORMS = {
  free: [1, 1, 2, 2, 3, 5, 10, 18, 26, 18, 10, 6, 4, 2, 1, 1, 1],
  pro: [1, 2, 4, 9, 17, 24, 17, 9, 6, 12, 22, 32, 23, 13, 6, 2, 1],
  enterprise: [1, 4, 12, 20, 12, 5, 9, 20, 30, 20, 9, 5, 12, 20, 12, 4, 1],
} satisfies Record<PricingPlan['id'], number[]>;

export function PlanWaveform({ plan }: { plan: PricingPlan['id'] }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 68 36"
      width="68"
      height="36"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
    >
      {WAVEFORMS[plan].map((height, i) => (
        <path key={i} d={`M${i * 4 + 2} ${18 - height / 2}v${height}`} />
      ))}
    </svg>
  );
}
