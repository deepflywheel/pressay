import { describe, expect, it } from 'vitest';
import { consentLabels } from '../../scripts/store/consent-labels.mjs';
import { playConsentBand } from '../../scripts/store/play-consent.mjs';

describe.each(['en-US', 'zh-CN', 'zh-TW'])('Google Play 隐私页截图 %s', (locale) => {
  const labels = consentLabels(locale);
  const row = (text: string, top: number, desc = '') => ({ text, top, bottom: top + 60, desc });
  const features = labels.promises.map((text: string, index: number) =>
    row(text, 300 + index * 100),
  );
  const disclosure = row(labels.disclosure, 1500);
  const details = row(labels.details, 1600);
  const action = row('', 1800, labels.action);

  it('处理详情链接与披露同属一个节点时，以披露上方留白放置卡片', () => {
    const inline = row(`${labels.disclosure} ${labels.details}`, 1500);
    expect(playConsentBand([...features, inline, action], labels)).toEqual({
      top: 908,
      bottom: 1452,
    });
  });

  it('详情链接独立可读时仍要求全部承诺、披露、详情与同意按钮可见', () => {
    const nodes = [...features, disclosure, details, action];
    expect(playConsentBand(nodes, labels)).toEqual({ top: 908, bottom: 1452 });
    for (const omitted of nodes) {
      const incomplete = nodes.filter((node) => node !== omitted);
      expect(playConsentBand([...incomplete, row('Soniox', 1350)], labels)).toBeNull();
    }
  });

  it('卡片会覆盖披露或承诺时拒绝生成', () => {
    const crowded = row(labels.disclosure, 920);
    expect(playConsentBand([...features, crowded, details, action], labels)).toBeNull();
  });
});
