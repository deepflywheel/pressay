// @vitest-environment jsdom
import { expect, it } from 'vitest';

import HomeMenu from '../../src/react/home-menu';
import { click, mount, prerender } from '../support/react-dom';

it('enables the compact menu after hydration and keeps both section and page links', async () => {
  const props = {
    label: 'Navigation',
    items: [
      { label: 'Features', href: '#modes' },
      { label: 'Privacy', href: '#privacy' },
      { label: 'Pricing', href: '/en/pricing/' },
      { label: 'Help center', href: '/en/help/' },
    ],
  };
  const selector = '[data-home-menu]';
  expect(prerender(HomeMenu, props).querySelector(selector)?.hasAttribute('disabled')).toBe(true);
  const mounted = await mount(HomeMenu, props);
  try {
    const button = mounted.container.querySelector<HTMLButtonElement>(selector)!;
    expect(button.disabled).toBe(false);
    expect(button.getAttribute('aria-label')).toBe(props.label);
    await click(button);
    const links = [...document.querySelectorAll('[role="menuitem"]')];
    expect(
      links.map((link) => ({ label: link.textContent, href: link.getAttribute('href') })),
    ).toEqual(props.items);
  } finally {
    await mounted.unmount();
  }
});
