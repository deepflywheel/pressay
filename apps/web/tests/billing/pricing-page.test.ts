import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';

import { pick } from '../../src/content/locale-copy';
import {
  ENTERPRISE_FEATURES,
  ENTERPRISE_FEATURES_HEADING,
  FREE_FEATURES,
  PRICING_HERO,
  PRICING_PLANS,
  PRICING_PRICE,
  PRO_FEATURES,
  PRO_FEATURES_HEADING,
} from '../../src/content/pricing';

import { LOCALES, pageHtml, renders } from '../support/site';

/**
 * Price Page Guard.
 *
 * The card entries align with the reference product pricing page, but only list the capabilities that this product has: This list is for product decision-making.
 * Adding an "Informal Question" means listing abilities that don't exist.
 * The features "Save 1 Day Every Week" and "Support for More than 100 Languages" are product decision exceptions registered in honesty, and the formal build will be produced as usual.
 */
describe('定价页', () => {
  it('Free 九条能力，Pro 增加三条，Enterprise 展示团队需求讨论项', () => {
    expect(PRICING_PLANS.map((plan) => plan.id)).toEqual(['free', 'pro', 'enterprise']);
    expect(FREE_FEATURES.map((feature) => feature.id)).toEqual([
      'unlimited-words',
      'clear-writing',
      'dictation-mode',
      'translate',
      'instruction-mode',
      'dictionary',
      'languages',
      'whisper-mode',
      'privacy-protection',
    ]);
    expect(PRO_FEATURES.map((feature) => feature.id)).toEqual([
      'unlimited-realtime',
      'enhanced-accuracy',
      'peak-priority',
    ]);
    expect(ENTERPRISE_FEATURES.map((feature) => feature.id)).toEqual([
      'team',
      'procurement',
      'deployment',
    ]);
    for (const { locale, prefix } of LOCALES) {
      const html = pageHtml(prefix, 'pricing');
      expect((html.match(/data-feature="/gu) ?? []).length, `${prefix} 定价页条目数`).toBe(15);
      // Each capability is preceded by a circle of the same size. The color for Free is neutral gray, for Pro it is emphasized in blue, and for Enterprise it is neutral gray.
      const checks = new JSDOM(html).window.document.querySelectorAll(
        '[data-feature] > svg[data-plan-check]',
      );
      expect(checks).toHaveLength(15);
      for (const check of checks) {
        expect(check.querySelector('circle')).not.toBeNull();
        expect(check.getAttribute('width')).toBe('20');
        const color =
          check.closest('[data-plan]')?.getAttribute('data-plan') === 'pro'
            ? 'text-accent'
            : 'text-muted';
        expect(check.getAttribute('class')?.split(/\s+/u)).toContain(color);
      }
      expect(html).not.toMatch(/plan-check-(?:free|pro)/u);
      expect(html).toContain('data-plan-cta="free"');
      expect(
        renders(html, pick(locale, PRO_FEATURES_HEADING)),
        `${prefix} 定价页缺 Pro 起头句`,
      ).toBe(true);
      expect(
        renders(html, pick(locale, ENTERPRISE_FEATURES_HEADING)),
        `${prefix} 定价页缺 Enterprise 起头句`,
      ).toBe(true);
      for (const feature of [...FREE_FEATURES, ...PRO_FEATURES, ...ENTERPRISE_FEATURES]) {
        expect(
          renders(html, pick(locale, feature.label)),
          `${prefix} 定价页缺条目 ${feature.id}`,
        ).toBe(true);
      }
      // Pro only enters the cycle page, and all three active actions are HeroUI link buttons.
      const doc = new JSDOM(html).window.document;
      const classes = (selector: string) => [...doc.querySelector(selector)!.classList];
      expect(doc.querySelector('[data-plan-cta="pro"]')!.tagName).toBe('SPAN');
      expect(doc.querySelector('[data-plan-cta="pro"]')!.textContent).toBe(
        pick(locale, PRICING_PLANS[1]!.cta),
      );
      expect(classes('[data-plan-cta="pro"]')).toEqual(
        expect.arrayContaining(['button', 'button--primary', 'button--lg', 'button--full-width']),
      );
      expect(doc.querySelector('[data-plan-cta="free"]')!.tagName).toBe('SPAN');
      expect(classes('[data-plan-cta="free"]')).toEqual(
        expect.arrayContaining(['button', 'button--outline', 'button--lg', 'button--full-width']),
      );
      // "Most Popular" is HeroUI accent soft sm Chip: The only identifier recommended for Pro, which works together with the primary action in the recommendation process.
      expect(doc.querySelectorAll('.chip.chip--accent.chip--soft.chip--sm')).toHaveLength(1);
      expect(html).not.toMatch(/btn-|badge-|data-label-/u);
      // References to capabilities that are available in other products, as well as notifications, status bars, and comparison tables from older versions, must not appear.
      for (const banned of [
        '随口提问',
        '隨口提問',
        'Ask anything',
        '<table',
        'data-interest',
        '收费尚未开放',
        '收費尚未開放',
        'Billing is not open',
      ]) {
        expect(html, `${prefix} 定价页出现「${banned}」`).not.toContain(banned);
      }
    }
  });

  it('本页不宣称免费公测或无需信用卡', () => {
    for (const { prefix } of LOCALES) {
      const html = pageHtml(prefix, 'pricing');
      const main = html.slice(html.indexOf('<main'), html.indexOf('</main>'));
      // All features of the Free Edition, plus the "Free Edition" mentioned in "Additional Features" refers to the name of the Free plan, not a free offer.
      expect(main, `${prefix} 定价页提到免费或公测`).not.toMatch(
        /免费(?!版)|免費(?!版)|公测|公測|for free|free during|public beta|no credit card/iu,
      );
      expect(html).not.toContain('data-beta-label');
    }
  });

  it('正式构建的页首是「升级到 Pro，每周节省 1 天」，旧的「省下打字的时间」不再出现', () => {
    for (const { locale, prefix } of LOCALES) {
      const html = pageHtml(prefix, 'pricing');
      expect(
        renders(html, pick(locale, PRICING_HERO.titleLead).trim()),
        `${prefix} 定价页缺标题引语`,
      ).toBe(true);
      expect(renders(html, pick(locale, PRICING_HERO.tail)), `${prefix} 定价页缺标题尾句`).toBe(
        true,
      );
      expect(html, `${prefix} 定价页仍是旧标题`).not.toMatch(
        /省下打字的时间|省下打字的時間|spend less time typing/u,
      );
    }
  });

  it('三张卡使用 HeroUI，均有边框，Pro 通过强调色边框与背景突出推荐', () => {
    for (const { locale, prefix } of LOCALES) {
      const doc = new JSDOM(pageHtml(prefix, 'pricing')).window.document;
      const card = (id: string) => doc.querySelector(`[data-plan="${id}"]`)!;
      for (const id of ['free', 'pro', 'enterprise']) {
        expect([...card(id).classList], `${prefix} ${id} 卡不是 HeroUI 卡片`).toEqual(
          expect.arrayContaining(['card', 'card--default', 'border', 'shadow-none']),
        );
        expect([...card(id).classList]).toEqual(
          expect.arrayContaining(
            id === 'pro'
              ? ['border-accent', 'bg-[color-mix(in_srgb,var(--accent)_5%,var(--surface))]']
              : ['border-border'],
          ),
        );
        // A single surface sequentially displays scheme information, actions, and capability lists, without nested subpanels.
        expect(card(id).querySelector(':scope > .bg-surface-secondary')).toBeNull();
        for (const selector of [
          '[data-plan-summary]',
          '[data-plan-action]',
          '[data-plan-features]',
        ]) {
          expect(
            card(id).querySelector(selector),
            `${prefix} ${id} 缺少 ${selector}`,
          ).not.toBeNull();
        }
        expect(card(id).hasAttribute('data-selected'), `${prefix} ${id} 卡不应呈选中态`).toBe(
          false,
        );
      }
      expect(doc.querySelector('[data-plan="pro"] .chip--accent')).not.toBeNull();
      expect(doc.querySelector('[data-plan="free"] .chip')).toBeNull();
      expect(
        doc
          .querySelector('[data-plan="pro"] [data-plan-cta="pro"]')
          ?.classList.contains('button--primary'),
      ).toBe(true);
      expect(doc.querySelector('.card-selected')).toBeNull();
      expect(
        doc.querySelector('[data-plan="enterprise"] [data-plan-price]')!.textContent,
      ).toContain(pick(locale, PRICING_PRICE.enterprise));
      expect(
        doc.querySelector('[data-plan="enterprise"] [data-plan-price]')!.textContent,
      ).toContain(pick(locale, PRICING_PRICE.enterpriseDetail));
      const enterprise = doc.querySelector('[data-plan="enterprise"] [data-plan-features]')!;
      expect(enterprise.querySelector('p')!.textContent).toBe(
        pick(locale, ENTERPRISE_FEATURES_HEADING),
      );
      expect(
        [...enterprise.querySelectorAll('[data-feature]')].map((feature) =>
          feature.getAttribute('data-feature'),
        ),
      ).toEqual(['team', 'procurement', 'deployment']);
      expect(enterprise.querySelector('[data-feature="team"]')!.textContent).toBe(
        pick(locale, ENTERPRISE_FEATURES[0]!.label),
      );
    }
  });
});
