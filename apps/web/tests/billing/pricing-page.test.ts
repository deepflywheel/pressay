import { PRO_OFFERS } from '@pressay/billing-catalog';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';

import { HOME_PRIVACY } from '../../src/content/home';
import { REALTIME_QUOTA_SUMMARY } from '../../src/content/free-allowance';
import { pick } from '../../src/content/locale-copy';
import {
  ENTERPRISE_FEATURES,
  ENTERPRISE_FEATURES_HEADING,
  FREE_FEATURES,
  PRICING_AUDIO,
  PRICING_FAQS,
  PRICING_HERO,
  PRICING_PLANS,
  PRICING_PRICE,
  PRO_FEATURES,
  PRO_FEATURES_HEADING,
} from '../../src/content/pricing';

import { LOCALES, pageHtml, renders } from '../support/site';

describe('定价页', () => {
  it('三语静态 HTML 直接展示在售 Pro 年付折合月价、币种和月付价，不含价格占位或加载提示', () => {
    const [monthly, yearly] = PRO_OFFERS;
    for (const { locale, prefix } of LOCALES) {
      const doc = new JSDOM(pageHtml(prefix, 'pricing')).window.document;
      const price = doc.querySelector('[data-plan="pro"] [data-plan-price]')!;
      const amount = new Intl.NumberFormat(locale, {
        style: 'currency',
        currency: yearly.currency,
        currencyDisplay: 'narrowSymbol',
      });
      expect(price.querySelector('[data-price-primary]')?.textContent).toBe(
        amount.format(yearly.amountMinor / 100 / 12),
      );
      expect(price.querySelector('[data-price-yearly]')?.parentElement?.textContent).toBe(
        `${yearly.currency} ${pick(locale, PRICING_PRICE.yearly)}`,
      );
      expect(price.querySelector('[data-price-monthly]')?.textContent).toBe(
        `${amount.format(monthly.amountMinor / 100)} ${pick(locale, PRICING_PRICE.monthly)}`,
      );
      expect(price.querySelector('.skeleton, [role="status"]')).toBeNull();
    }
  });

  it('脚本启动前即可看见实时额度、完整问答和同语言退款与联系入口', () => {
    for (const { locale, prefix } of LOCALES) {
      const doc = new JSDOM(pageHtml(prefix, 'pricing')).window.document;
      expect(doc.querySelector('[data-plan="free"] [data-plan-price]')?.textContent).toContain(
        pick(locale, REALTIME_QUOTA_SUMMARY),
      );
      const answers = doc.querySelectorAll('[data-faq] [role="group"][aria-hidden="false"]');
      expect(Array.from(answers, (answer) => answer.textContent)).toEqual(
        PRICING_FAQS.map(({ answer }) => pick(locale, answer)),
      );
      for (const destination of ['refund', 'contact']) {
        expect(doc.querySelector(`main a[href="/${prefix}/${destination}/"]`)).not.toBeNull();
      }
    }
  });

  it('所有方案共用音频直连说明，三语均可在方案选择前查看数据流向', () => {
    for (const { locale, prefix } of LOCALES) {
      const doc = new JSDOM(pageHtml(prefix, 'pricing')).window.document;
      const note = doc.querySelector('main .page-hero .pricing-audio')!;
      expect(note.querySelector('span')?.textContent).toBe(pick(locale, PRICING_AUDIO));
      expect(note.querySelector('a')?.getAttribute('href')).toBe(`/${prefix}/trust/`);
      expect(note.querySelector('a')?.textContent?.trim()).toBe(
        pick(locale, HOME_PRIVACY.dataFlow),
      );
      expect(doc.querySelector('main')?.textContent).not.toMatch(
        /隐私保护|隱私保護|Privacy protection/iu,
      );
      const plans = doc.querySelector('[role="group"][aria-describedby="pricing-audio"]')!;
      expect(plans.querySelectorAll('[data-plan]')).toHaveLength(3);
      expect(note.querySelector('span')?.id).toBe('pricing-audio');
      expect(doc.querySelectorAll('.pricing-audio')).toHaveLength(1);
    }
  });

  it('Free 八条能力，Pro 增加三条，Enterprise 展示团队需求讨论项', () => {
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
      expect((html.match(/data-feature="/gu) ?? []).length, `${prefix} 定价页条目数`).toBe(14);
      // One neutral checkmark per benefit; only the plan action emphasizes Pro.
      const checks = new JSDOM(html).window.document.querySelectorAll(
        '[data-feature] > svg[data-plan-check]',
      );
      expect(checks).toHaveLength(14);
      for (const check of checks) {
        expect(check.querySelector('path')).not.toBeNull();
        expect(check.getAttribute('width')).toBe('20');
        expect(check.classList.contains('text-foreground')).toBe(true);
        expect(check.getAttribute('aria-hidden')).toBe('true');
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
      // Pro only opens the period selection page; it never creates a checkout here.
      const doc = new JSDOM(html).window.document;
      const classes = (selector: string) => [...doc.querySelector(selector)!.classList];
      expect(doc.querySelector('[data-plan-cta="pro"]')!.tagName).toBe('SPAN');
      expect(doc.querySelector('[data-plan-cta="pro"]')!.textContent).toBe(
        pick(locale, PRICING_PLANS[1]!.cta),
      );
      expect(classes('[data-plan-cta="pro"]')).toEqual(
        expect.arrayContaining(['link', 'site-ink-action']),
      );
      expect(doc.querySelector('[data-plan-cta="free"]')!.tagName).toBe('SPAN');
      expect(classes('[data-plan-cta="free"]')).toEqual(
        expect.arrayContaining(['button', 'button--outline', 'button--lg', 'button--full-width']),
      );
      expect(doc.querySelectorAll('[data-plan] .chip')).toHaveLength(0);
      expect(doc.querySelector('[data-plan-cta="enterprise"]')!.tagName).toBe('BUTTON');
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

  it('三语定价页使用方案标题，不宣称每周节省的时间', () => {
    for (const { locale, prefix } of LOCALES) {
      const html = pageHtml(prefix, 'pricing');
      const doc = new JSDOM(html).window.document;
      expect(doc.querySelector('h1.site-title')?.textContent).toBe(pick(locale, PRICING_HERO));
      expect(html, `${prefix} 定价页仍是旧标题`).not.toMatch(
        /省下打字的时间|省下打字的時間|spend less time typing|每[周週][节節]省 1 天|save a day every week/iu,
      );
    }
  });

  it('三张方案卡使用 HeroUI，Pro 使用对比边框和唯一的实心跳转入口', () => {
    for (const { locale, prefix } of LOCALES) {
      const doc = new JSDOM(pageHtml(prefix, 'pricing')).window.document;
      const card = (id: string) => doc.querySelector(`[data-plan="${id}"]`)!;
      for (const id of ['free', 'pro', 'enterprise']) {
        expect([...card(id).classList], `${prefix} ${id} 卡不是 HeroUI 卡片`).toEqual(
          expect.arrayContaining(['card', 'card--default', 'border', 'shadow-none']),
        );
        expect([...card(id).classList]).toEqual(
          expect.arrayContaining(id === 'pro' ? ['border-foreground'] : ['border-border']),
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
      expect(doc.querySelectorAll('[data-plan] .site-ink-action')).toHaveLength(1);
      expect(doc.querySelector('[data-plan="free"] .chip')).toBeNull();
      expect(
        doc
          .querySelector('[data-plan="pro"] [data-plan-cta="pro"]')
          ?.classList.contains('site-ink-action'),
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
