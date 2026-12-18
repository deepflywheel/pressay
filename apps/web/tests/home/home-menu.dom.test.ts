// @vitest-environment jsdom
import { expect, it } from 'vitest';

import HomeMenu from '../../src/react/home-menu';
import { click, mount, prerender } from '../support/react-dom';

it.each([
  {
    position: '页头',
    footer: false,
    selector: '[data-home-menu]',
    label: 'Navigation',
    hrefs: ['#modes', '#privacy', '/en/pricing/'],
  },
  {
    position: '页脚',
    footer: true,
    selector: '[data-policy-menu]',
    label: 'Legal',
    hrefs: ['/en/trust/', '/en/terms/', '/en/cookies/', '/en/refund/'],
  },
])(
  '$position菜单在脚本加载后启用，展开后原样列出当前语言的目标链接',
  async ({ footer, selector, label, hrefs }) => {
    const props = {
      label,
      footer,
      items: hrefs.map((href) => ({ href, label: href.slice(1) })),
    };
    expect(prerender(HomeMenu, props).querySelector(selector)?.hasAttribute('disabled')).toBe(true);
    const mounted = await mount(HomeMenu, props);
    try {
      const button = mounted.container.querySelector<HTMLButtonElement>(selector)!;
      expect(button.disabled).toBe(false);
      expect(button.textContent).toBe(footer ? label : '');
      expect(button.getAttribute('aria-label')).toBe(props.label);
      await click(button);
      const links = [...document.querySelectorAll('[role="menuitem"]')];
      expect(
        links.map((link) => ({ label: link.textContent, href: link.getAttribute('href') })),
      ).toEqual(props.items);
    } finally {
      await mounted.unmount();
    }
  },
);
