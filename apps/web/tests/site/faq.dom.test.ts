// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import Faq from '../../src/react/faq';
import { click, mount, prerender, type Mounted } from '../support/react-dom';

let mounted: Mounted | undefined;

afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

describe('常见问题', () => {
  it('问答在构建期全部渲染，激活前问题不可点，激活后按下问题展开答案', async () => {
    const items = [{ id: 'a', question: 'Free or Pro?', answer: 'Pro adds unlimited words.' }];
    const before = prerender(Faq, { items });

    expect(before.body.textContent).toContain('Pro adds unlimited words.');
    expect(before.querySelector('button')?.hasAttribute('disabled')).toBe(true);
    mounted = await mount(Faq, { items });

    expect(mounted.container.textContent).toContain('Pro adds unlimited words.');
    const trigger = mounted.container.querySelector<HTMLButtonElement>(
      '[data-slot="accordion-trigger"], button',
    )!;

    expect(trigger.disabled).toBe(false);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    await click(trigger);

    expect(trigger.getAttribute('aria-expanded')).toBe('true');
  });
});
