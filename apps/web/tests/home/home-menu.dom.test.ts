// @vitest-environment jsdom
import { expect, it } from 'vitest';

import HomeMenu from '../../src/react/home-menu';
import { click, mount, prerender } from '../support/react-dom';

it('页头菜单在脚本加载后启用，展开后原样列出当前语言的章节和内页链接', async () => {
  const props = {
    label: 'Navigation',
    items: [
      { label: 'Features', href: '#modes' },
      { label: 'Open Source & Privacy', href: '#privacy' },
      { label: 'Pricing', href: '/en/pricing/' },
    ],
  };
  const selector = '[data-home-menu]';
  expect(prerender(HomeMenu, props).querySelector(selector)?.hasAttribute('disabled')).toBe(true);
  const mounted = await mount(HomeMenu, props);
  try {
    const button = mounted.container.querySelector<HTMLButtonElement>(selector)!;
    expect(button.disabled).toBe(false);
    expect(button.textContent).toBe('');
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
