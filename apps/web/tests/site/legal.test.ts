import { PRIVACY_VERSION } from '@pressay/contracts';
import { describe, expect, it } from 'vitest';
import { LEGAL_PAGES, LEGAL_UPDATED, fillLegalTokens } from '../../src/content/legal';
import { pick } from '../../src/content/locale-copy';
import { LOCALES, pageHtml, renders } from '../support/site';

/** Translate the entire text of the legal document into plain text to facilitate page-level assertions for consistency. */
function flattenLegal(
  kind: 'privacy' | 'terms' | 'data-controls',
  locale: 'zh-CN' | 'en-US' | 'zh-TW',
): string {
  const page = LEGAL_PAGES[kind];
  const parts: string[] = [...pick(locale, page.intro)];
  for (const section of page.sections) {
    parts.push(pick(locale, section.heading));
    for (const block of section.blocks) parts.push(...pick(locale, block.body));
    for (const subsection of section.subsections ?? []) {
      parts.push(pick(locale, subsection.heading));
      for (const block of subsection.blocks) parts.push(...pick(locale, block.body));
    }
  }
  return parts.join('\n');
}

describe('1.0 定位与行为守卫', () => {
  it('数据控制页逐条枚举对目标应用的三条读取边界', () => {
    const boundary = LEGAL_PAGES['data-controls'].sections.find(
      (section) => section.id === 'write-only-boundary',
    );

    expect(boundary, '数据控制页缺 write-only-boundary 段').toBeDefined();
    const negations = boundary?.blocks.find((block) => block.kind === 'ul');

    expect(negations, 'write-only-boundary 段缺三条读取边界列表').toBeDefined();

    // Three boundaries represent the number of commitments made to the outside world. Any language that lacks one boundary is considered to be less transparent.
    for (const { locale } of LOCALES) {
      expect(pick(locale, negations!.body)).toHaveLength(3);
    }
    // Align the tone of data word for word.
    const zh = pick('zh-CN', negations!.body);

    expect(zh[0]).toContain('口述旁证');
    expect(zh[0]).toContain('手机只读取键盘当前输入框');
    expect(zh[0]).toContain('临时会话文件');
    expect(zh[1]).toContain('原选区作为素材，写入前再次比对');
    expect(zh[1]).toContain('原选区、口述指令与结果保存在本机历史');
    expect(zh[1]).toContain('保存与删除设置同样适用');
    expect(pick('en-US', negations!.body)[1]).toContain('checks it again before insertion');
    expect(pick('en-US', negations!.body)[1]).toContain('on this device');
    expect(pick('zh-TW', negations!.body)[1]).toContain('寫入前再次比對');
    expect(pick('zh-TW', negations!.body)[1]).toContain('儲存在本機歷史');
    expect(zh[2]).toContain('写入后短暂留意修改');
    expect(zh[2]).toContain('自动添加到你的词典');
    expect(zh[2]).toContain('href="#dictionary-learning"');

    for (const { locale, prefix } of LOCALES) {
      const html = pageHtml(prefix, 'data-controls');
      for (const item of pick(locale, negations!.body)) {
        expect(renders(html, item), `${prefix} 数据控制页缺一条读取边界：${item}`).toBe(true);
      }
    }
  });

  it('三语第三方服务清单列出 App 隐私文案中的全部语音供应商', () => {
    const list = LEGAL_PAGES.privacy.sections
      .find(({ id }) => id === 'third-parties')!
      .subsections!.find(({ id }) => id === 'third-party-services')!;

    for (const { locale, prefix } of LOCALES) {
      const items = pick(locale, list.blocks[0]!.body);
      const elevenLabs = items.find((item) => item.includes('ElevenLabs'));
      expect(elevenLabs, `${locale} 第三方服务清单缺 ElevenLabs`).toBeDefined();
      expect(items.some((item) => item.includes('Soniox'))).toBe(true);
      expect(
        renders(pageHtml(prefix, 'privacy'), elevenLabs!),
        `${prefix}/privacy 缺 ElevenLabs 条目`,
      ).toBe(true);
    }
  });

  it('隐私政策和数据控制页的发布日期都与登录授权的隐私版本一致', () => {
    expect(LEGAL_UPDATED.privacy).toBe(PRIVACY_VERSION);
    expect(LEGAL_UPDATED['data-controls']).toBe(PRIVACY_VERSION);
  });

  it.each(LOCALES)(
    '$locale 官网说明学词时哪些平台会读取选区，鸿蒙检测到选区即结束观察',
    ({ locale, prefix }) => {
      const facts = {
        'zh-CN': [
          '在支持读取选区的平台上',
          '鸿蒙键盘检测到选区时会结束观察',
          '不会为学词读取选中的文字',
          '最后一份有效快照',
        ],
        'zh-TW': [
          '在支援讀取選取範圍的平台上',
          '鴻蒙鍵盤偵測到選取範圍時會結束觀察',
          '不會為了學習用詞而讀取選取的文字',
          '最後一份有效快照',
        ],
        'en-US': [
          'On platforms that support reading the selection',
          'On HarmonyOS, the keyboard stops checking for edits when it detects a selection',
          'does not read selected text for word learning',
          'last valid snapshot',
        ],
      };
      for (const page of ['privacy', 'data-controls', 'trust', 'help'] as const) {
        const html = pageHtml(prefix, page);
        for (const fact of facts[locale])
          expect(renders(html, fact), prefix + '/' + page + ' ' + fact).toBe(true);
      }
    },
  );

  it('三语隐私政策披露通知的去重、受理时间和账户删除，通知不视为同意', () => {
    const account = LEGAL_PAGES.privacy.sections
      .find(({ id }) => id === 'collect')!
      .subsections!.find(({ id }) => id === 'account')!;
    for (const { locale, prefix } of LOCALES) {
      const paragraph = pick(locale, account.blocks[0]!.body)[1]!;
      expect(paragraph).toMatch(/重复发送|重複寄送|duplicate emails/u);
      expect(paragraph).toMatch(/邮件服务受理时间|郵件服務受理時間|email service accepted/u);
      expect(paragraph).toMatch(/不代表你同意|does not indicate consent/u);
      expect(paragraph).toMatch(/删除账户|刪除帳戶|delete your account/u);
      expect(renders(pageHtml(prefix, 'privacy'), paragraph)).toBe(true);
    }
  });

  it('三语隐私政策和数据控制页同步披露词典自动添加及供应商留存', () => {
    const privacy = LEGAL_PAGES.privacy.sections
      .find(({ id }) => id === 'collect')!
      .subsections!.find(({ id }) => id === 'voice-and-text')!;
    const disclosure = privacy.blocks[privacy.blocks.length - 1];

    for (const { locale, prefix } of LOCALES) {
      const paragraphs = pick(locale, disclosure.body);
      const [purpose, timing, request, processing, storage, retention] = paragraphs;
      expect(purpose).toMatch(/同一输入框|同一欄位|same field/u);
      expect(purpose).toMatch(/密码框|密碼欄位|Password fields/u);
      expect(purpose).toMatch(/编辑或删除|編輯或刪除|edit or delete/u);
      expect(timing).toMatch(/剪贴板.*15 秒|剪貼簿.*15 秒|clipboard.*15 seconds/u);
      expect(request).toMatch(
        /两份局部文字快照.*修改前后|兩份局部文字快照.*修改前後|two snapshots.*before and after/u,
      );
      expect(request).toMatch(/输入框较短.*全部文字|欄位較短.*全部文字|short field.*entire text/u);
      expect(request).toMatch(
        /应用名称和应用标识符|App 名稱和 App 識別碼|app name and app identifier/u,
      );
      expect(processing).toContain('Amazon Bedrock');
      expect(processing).toMatch(
        /只有未能取得有效结果时，阿里云百炼才可能|只有未能取得有效結果時，阿里雲百煉才可能|Alibaba Cloud Model Studio.*only if.*cannot obtain a valid result/u,
      );
      expect(processing).toMatch(
        /不向.*转交.*应用标识符|不會.*App 識別碼轉交|does not forward the app identifier/u,
      );
      expect(storage).toMatch(
        /丢弃.*数据库或日志.*训练|丟棄.*資料庫或記錄檔.*訓練|discard.*database or logs.*train/u,
      );
      expect(retention).toMatch(/默认.*30 天.*2 年|預設.*30 天.*2 年|default.*30 days.*two years/u);
      expect(retention).toMatch(/Amazon Bedrock.*(?:标记|標記|flagged).*30/u);
      expect(retention).toContain(
        'https://www.alibabacloud.com/help/en/model-studio/data-retention-policy',
      );
      expect(retention).toContain(
        'https://docs.aws.amazon.com/bedrock/latest/userguide/abuse-detection.html',
      );
      for (const page of ['privacy', 'data-controls'] as const) {
        const html = pageHtml(prefix, page);
        expect(html).toContain(
          'href="https://www.alibabacloud.com/help/en/model-studio/data-retention-policy"',
        );
        expect(html).toContain(
          'href="https://docs.aws.amazon.com/bedrock/latest/userguide/abuse-detection.html"',
        );
        expect(html).toMatch(
          /阿里云百炼可同时收到|阿里雲百煉可同時收到|Alibaba Cloud Model Studio may receive[^.]*at the same time/u,
        );
        for (const paragraph of paragraphs) {
          expect(renders(html, paragraph), `${prefix}/${page} 缺词典处理说明`).toBe(true);
        }
      }
    }
  });

  it('数据控制页说明唯一确认路径、指令模式边界与空闲不开麦', () => {
    const zhText = flattenLegal('data-controls', 'zh-CN');

    expect(zhText).toContain('再次点按快捷键即确认直接写入');
    expect(zhText).toContain('改写只替换点按时冻结的那段选区');
    expect(zhText).toContain('以及点按那一刻的选中文字');
    expect(zhText).not.toContain('编辑区');
    expect(zhText).toContain('唯一例外是你明确开启的 iOS「随时语音」');
    expect(zhText).toContain('待命音频在本机立即丢弃，不保存、不转写、不联网');
    expect(zhText).toContain('点按会进入界面可见的连续口述');
    expect(zhText).toContain('胶囊只在口述进行中出现，点击它只会结束或中止这一次，不会开始录音');
    // Discarded old criteria cannot be revived (they contradict the descriptions of the current two gestures).
    expect(zhText).not.toContain('取消的录音立即销毁，不进入网络');
    expect(zhText).not.toContain('只在你按住热键期间');
    expect(zhText).not.toContain('与云端还有明显差距');
    expect(zhText).not.toContain('选区只读一次');
    expect(zhText).not.toContain('客户端不采集任何目标应用的上下文');

    // All three languages must have the microphone section, and it must be actually rendered—missing paragraphs in English-Fanyang were once invisible to everyone.
    const microphone = LEGAL_PAGES['data-controls'].sections.find(
      (section) => section.id === 'microphone',
    );

    expect(microphone).toBeDefined();
    for (const { locale, prefix } of LOCALES) {
      const html = pageHtml(prefix, 'data-controls');
      for (const block of microphone!.blocks) {
        for (const paragraph of pick(locale, block.body)) {
          expect(renders(html, paragraph), `${prefix} 数据控制页缺麦克风段落`).toBe(true);
        }
      }
    }
  });
});

it('法务占位符只替换认得的，认不出的原样留在页面上', () => {
  const tokens = {
    host: 'pressay.ai',
    email: 'support@example.com',
    dataControlsHref: '/data-controls/',
    privacyHref: '/privacy/',
    cookiesHref: '/cookies/',
    refundHref: '/refund/',
  };

  expect(fillLegalTokens('写信到 {email}，{unknown} 不吞掉', tokens)).toBe(
    '写信到 support@example.com，{unknown} 不吞掉',
  );
});
