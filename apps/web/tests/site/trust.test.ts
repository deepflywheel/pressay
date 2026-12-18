import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { LOCALES, pageHtml } from '../support/site';

const providerAnchor = 'third-party-services';

describe.each(LOCALES)('Trust page ($prefix)', ({ prefix }) => {
  const trustPath = `/${prefix}/trust/`;
  const privacyPath = `/${prefix}/privacy/`;

  it('exposes the localized public page from the homepage and site footer', () => {
    const home = new JSDOM(pageHtml(prefix, '')).window.document;
    expect(home.querySelector(`#privacy a[href="${trustPath}"]`)).not.toBeNull();
    expect(home.querySelector(`footer a[href="${trustPath}"]`)).not.toBeNull();

    const trust = new JSDOM(pageHtml(prefix, 'trust')).window.document;
    expect(trust.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(
      `https://pressay.ai${trustPath}`,
    );
    expect(trust.querySelector('meta[name="robots"]')?.getAttribute('content') ?? '').not.toContain(
      'noindex',
    );
    expect(trust.querySelectorAll('#data-use [data-slot="accordion-item"]')).toHaveLength(5);
    expect(trust.querySelector(`a[href="/${prefix}/data-controls/"]`)).not.toBeNull();
  });

  it('首屏分别说明语音直达与文字及所需上下文的云端处理，反馈附带录音单独披露', () => {
    const trust = new JSDOM(pageHtml(prefix, 'trust')).window.document;
    const routes = [...trust.querySelectorAll('.reading-head .trust-routes dd')];
    expect(routes).toHaveLength(2);
    expect(routes[0]?.textContent).toMatch(
      /不经过 Pressay 服务器|不經過 Pressay 伺服器|bypasses Pressay’s servers/u,
    );
    expect(routes[0]?.textContent).toMatch(
      /语音识别服务商|語音辨識服務商|speech recognition provider/u,
    );
    expect(routes[1]?.textContent).toMatch(
      /Pressay.*(?:文字处理服务商|文字處理服務商|text processing providers).*(?:上下文|context)/u,
    );
    const feedback = trust.querySelector('#data-use [data-slot="accordion-item"]:last-child');
    expect(feedback?.textContent).toMatch(/本机录音|本機錄音|local recording/u);
    expect(feedback?.textContent).toContain('90');
    expect(trust.querySelector('#your-controls')?.textContent).toMatch(
      /训练模型|訓練模型|train models/u,
    );
  });

  it('renders the same provider disclosure as the privacy policy', () => {
    const trust = new JSDOM(pageHtml(prefix, 'trust')).window.document;
    const privacy = new JSDOM(pageHtml(prefix, 'privacy')).window.document;
    const list = (node: Element | null | undefined) =>
      [...(node?.querySelectorAll('li') ?? [])].map((item) => item.textContent?.trim());

    const policyItems = list(privacy.getElementById(providerAnchor)?.nextElementSibling);
    expect(policyItems).not.toHaveLength(0);
    expect(list(trust.getElementById(providerAnchor))).toEqual(policyItems);
    expect(trust.querySelector(`a[href="${privacyPath}#${providerAnchor}"]`)).not.toBeNull();
  });
});
