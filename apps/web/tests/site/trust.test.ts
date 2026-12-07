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
