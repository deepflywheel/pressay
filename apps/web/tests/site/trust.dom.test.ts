// @vitest-environment jsdom
import { expect, it } from 'vitest';
import TrustScenarios from '../../src/react/trust-scenarios';
import { click, mount, prerender } from '../support/react-dom';

const props = { locale: 'en-US' } as const;
const triggers = '[data-slot="accordion-trigger"]';

it('renders all disclosures before hydration and opens the first one on activation', async () => {
  const staticPage = prerender(TrustScenarios, props);
  const staticTriggers = [...staticPage.querySelectorAll<HTMLButtonElement>(triggers)];
  expect(staticTriggers).toHaveLength(5);
  for (const trigger of staticTriggers) {
    expect(trigger.disabled).toBe(true);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
  }
  expect(
    staticPage.querySelector('a[href="/en/data-controls/#dictionary-learning"]'),
  ).not.toBeNull();

  const mounted = await mount(TrustScenarios, props);
  try {
    const [liveRecognition, recordingRecovery] =
      mounted.container.querySelectorAll<HTMLButtonElement>(triggers);
    expect(liveRecognition?.disabled).toBe(false);
    expect(liveRecognition?.getAttribute('aria-expanded')).toBe('true');
    expect(recordingRecovery?.getAttribute('aria-expanded')).toBe('false');

    await click(recordingRecovery!);
    expect(recordingRecovery?.getAttribute('aria-expanded')).toBe('true');
    expect(liveRecognition?.getAttribute('aria-expanded')).toBe('true');
  } finally {
    await mounted.unmount();
  }
});

it('re-aligns a linked section once activation collapses the disclosures', async () => {
  const target = document.createElement('section');
  target.id = 'third-party-services';
  const scrolled: unknown[] = [];
  target.scrollIntoView = () => scrolled.push(target);
  document.body.append(target);
  try {
    history.replaceState(null, '', '#missing-section');
    const missing = await mount(TrustScenarios, props);
    await missing.unmount();
    expect(scrolled).toHaveLength(0);

    history.replaceState(null, '', '#third-party-services');
    const linked = await mount(TrustScenarios, props);
    await linked.unmount();
    expect(scrolled).toEqual([target]);
  } finally {
    history.replaceState(null, '', location.pathname);
    target.remove();
  }
});
