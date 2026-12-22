import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { LOCALES, pageHtml } from '../support/site';

const providerAnchor = 'third-party-services';
const alternateProvider = /阿里云百炼|阿里雲百煉|Alibaba Cloud Model Studio/u;

describe.each(LOCALES)('隐私与数据安全页（$prefix）', ({ prefix }) => {
  const trustPath = `/${prefix}/trust/`;
  const privacyPath = `/${prefix}/privacy/`;

  it('首页隐私区和页脚链接到同语言的公开详情页，页面可索引并提供数据控制入口', () => {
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
    expect(trust.querySelector('.trust-routes dt')?.textContent).toMatch(
      /语音直达识别服务商|語音直達辨識服務商|Audio goes straight to the speech provider/u,
    );
    expect(routes[0]?.textContent).toMatch(
      /默认使用 Soniox|預設使用 Soniox|Soniox is the default/u,
    );
    expect(routes[0]?.textContent).toMatch(
      /两家服务都可用|兩家服務都可用|both services are available/u,
    );
    expect(routes[0]?.textContent).toMatch(alternateProvider);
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

  it('实时音频对比只展示直连和匿名中转示例，仅中转路径经过应用服务器，图内无操作控件', () => {
    const trust = new JSDOM(pageHtml(prefix, 'trust')).window.document;
    const compare = trust.querySelector('.trust-compare')!;
    expect(compare.querySelectorAll('[data-path]')).toHaveLength(2);
    expect(
      compare.querySelector('button, [role="button"], a, input, select, [tabindex]'),
    ).toBeNull();

    // Check the complete visible vocabulary independently of the copy module.
    const labels = {
      'zh-hans': ['Pressay 直连', '中转示例', '你的设备', '应用服务器', '语音识别服务商'],
      'zh-hant': ['Pressay 直連', '中轉範例', '你的裝置', '應用程式伺服器', '語音辨識服務商'],
      en: ['Direct with Pressay', 'Relay example', 'Your device', 'App server', 'Speech provider'],
    } as const;
    const [direct, relay, device, server, provider] = labels[prefix];
    for (const [kind, nodes, words] of [
      ['direct', ['device', 'provider'], [direct, device, provider]],
      ['relay', ['device', 'server', 'provider'], [relay, device, server, provider]],
    ] as const) {
      const row = compare.querySelector(`[data-path="${kind}"]`)!;
      expect(row.getAttribute('aria-label')).toBe(`${words[0]} · ${words.slice(1).join(' → ')}`);
      expect(
        [...row.querySelectorAll('[data-node]')].map((el) => el.getAttribute('data-node')),
      ).toEqual(nodes);
      expect(row.textContent?.replace(/\s+/gu, '')).toBe(words.join('').replace(/\s+/gu, ''));
    }
  });

  it('第三方服务清单与同语言隐私政策的披露内容及顺序一致，并链接至该政策章节', () => {
    const trust = new JSDOM(pageHtml(prefix, 'trust')).window.document;
    const privacy = new JSDOM(pageHtml(prefix, 'privacy')).window.document;
    const list = (node: Element | null | undefined) =>
      [...(node?.querySelectorAll('li') ?? [])].map((item) => item.textContent?.trim());

    const policyItems = list(privacy.getElementById(providerAnchor)?.nextElementSibling);
    expect(policyItems).not.toHaveLength(0);
    expect(list(trust.getElementById(providerAnchor))).toEqual(policyItems);
    expect(trust.querySelector(`a[href="${privacyPath}#${providerAnchor}"]`)).not.toBeNull();
  });

  it('第三方服务清单不在服务商名称后附地名，末项单独说明各项服务的处理地域', () => {
    const trust = new JSDOM(pageHtml(prefix, 'trust')).window.document;
    const services = [...trust.querySelectorAll(`#${providerAnchor} li`)].map((row) =>
      row.textContent.trim(),
    );
    const locations = services.pop();
    expect(services).toHaveLength(5);
    expect(services[0]).toContain('Soniox');
    expect(services[0]).toMatch(alternateProvider);
    expect(services[1]).toContain('ElevenLabs');
    expect(services[2]).toContain('Amazon Bedrock');
    expect(services[2]).toMatch(alternateProvider);
    expect(services[2]).toMatch(/同时|同時|at the same time/u);
    expect(services[3]).toContain('Amazon Bedrock');
    expect(services[3]).toMatch(alternateProvider);
    expect(services[3]).toMatch(
      /只有未能取得有效结果|只有未能取得有效結果|only if.*cannot obtain a valid result/u,
    );
    expect(services[4]).toMatch(
      /邮箱地址.*邮件内容|電子郵件地址.*郵件內容|email address.*message content/u,
    );
    expect(services[4]).toMatch(
      /登录.*删除账户.*隐私政策更新|登入.*刪除帳戶.*隱私權政策更新|sign-in.*account deletion.*privacy policy updates/u,
    );
    expect(services[4]).toMatch(
      /Resend.*(?:阿里云邮件推送|阿里雲郵件推送|Alibaba Cloud DirectMail)/u,
    );
    expect(services.join(' ')).not.toMatch(
      /美国|美國|北京|新加坡|United States|\bUS\b|Beijing|Singapore/u,
    );
    expect(locations).toMatch(/^(?:处理地域|處理地區|Processing locations)/u);
    expect(locations).toMatch(
      /Soniox[^.。]*(?:美国|美國|United States)[^.。]*(?:阿里云百炼|阿里雲百煉|Alibaba Cloud Model Studio)[^.。]*(?:中国北京|中國北京|Beijing, China)/u,
    );
    expect(locations).toMatch(/ElevenLabs[^.。]*(?:美国|美國|United States)/u);
    expect(locations).toMatch(
      /Amazon Bedrock[^.。]*(?:阿里云百炼|阿里雲百煉|Alibaba Cloud Model Studio)[^.。]*(?:美国|美國|United States)/u,
    );
    expect(locations).toMatch(
      /(?:阿里云邮件推送|阿里雲郵件推送|Alibaba Cloud DirectMail)[^.。]*(?:新加坡|Singapore)/u,
    );
    expect(locations).toMatch(
      /(?:旧版官网|舊版官網|earlier version)[^.。]*PostHog[^.。]*(?:美国|美國|\bUS\b)/u,
    );
  });

  it('Cookie 政策保留旧版 PostHog 记录删除指引，处理地域只在第三方服务清单说明', () => {
    const cookies = new JSDOM(pageHtml(prefix, 'cookies')).window.document;
    const stats = cookies.querySelector('.reading-body')!.textContent;
    expect(stats).toMatch(
      /PostHog.*(?:删除历史分析记录|刪除歷史分析記錄|deletion of historical analytics records)/su,
    );
    expect(stats).not.toMatch(/美国|美國|United States|\bUS\b/u);
  });

  it('自动添加词条说明修改前后的取材范围，含选中文字与应用名称', () => {
    const trust = new JSDOM(pageHtml(prefix, 'trust')).window.document;
    const sent = trust.querySelector('#data-use [data-slot="accordion-item"]:nth-child(4) dd');
    expect(sent?.textContent).toMatch(
      /修改前后光标附近.*选中的内容.*应用名称|修改前後游標附近.*選取的內容.*App 名稱|nearby text before and after.*selection.*app name/u,
    );
  });

  it('不用展开即可区分实时识别与整段恢复的接收方和留存规则', () => {
    const trust = new JSDOM(pageHtml(prefix, 'trust')).window.document;
    const [live, recovery, text] = trust.querySelectorAll('#data-use [data-slot="accordion-item"]');
    const summary = (item: Element) =>
      item.querySelector('[data-slot="accordion-trigger"]')?.textContent;
    expect(summary(live!)).toContain('Soniox');
    expect(summary(live!)).toMatch(alternateProvider);
    expect(live?.querySelector('dl')?.textContent).toMatch(
      /连接失败.*可能尝试另一家|連線失敗.*可能嘗試另一家|connection fails.*may try the other service/u,
    );
    expect(live?.querySelector('dl a')?.getAttribute('href')).toBe(
      `${trustPath}#${providerAnchor}`,
    );
    expect(summary(recovery!)).toContain('ElevenLabs');
    expect(summary(recovery!)).toMatch(/默认保留|預設保留|by default/u);
    expect(recovery?.querySelector('dl')?.textContent).toMatch(/额度用尽|額度用盡|quota runs out/u);
    expect(recovery?.querySelector('dl')?.textContent).toContain('9');
    expect(text?.querySelector('dl')?.textContent).toMatch(/光标|游標|cursor/u);
    expect(text?.querySelector('dl')?.textContent).toMatch(/应用标识|App 識別碼|app identifier/u);
  });
});
