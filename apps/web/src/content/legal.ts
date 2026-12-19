import { COOKIES } from './cookies';
import { FREE_ALLOWANCE } from './free-allowance';
import type { Copy, CopyOf } from './locale-copy';

/**
 * Complete visible content for three legal documents: privacy / terms / data-controls.
 *
 * Why do these three pages share the same module: they promise the same set of facts to the outside (content not stored in the database, not used for training)
 * History only on local machine, account deletion boundary), split into three files, then the cost of fixing one missing point from two points by the user is "three copies of the text"
 * Contradictory form of acceptance. Sharing a module, three pages appear simultaneously when the caliber is changed.
 *
 * Why decouple dates from languages: Before the revision, the privacy description in Chinese was written as 2026-08-11, while in English with Chinese translation it was written as 2026-08-06.
 * The same policy claims two effective times for readers in different languages, which is a bifurcation at the legal fact level, not a translation issue.
 * Therefore, the update date is only stored as an ISO string with a single value, and formatting is handled by the rendering layer.
 */

export const LEGAL_KINDS = ['privacy', 'terms', 'data-controls', 'cookies'] as const;
export type LegalKind = (typeof LEGAL_KINDS)[number];

/**
 * Date update is independent of language: The same text is effective for readers in three different languages on the same day.
 * Only save ISO, do not save the version with language information like "August 11, 2026".
 */
export const LEGAL_UPDATED: Record<LegalKind, string> = {
  privacy: '2026-12-16',
  terms: '2026-11-05',
  'data-controls': '2026-11-26',
  cookies: '2026-11-26',
};

/**
 * placeholders allowed in copywriting, all three languages must use the same set:
 * `{host}` Site Host Name, `{email}` Customer Service Email, `{dataControlsHref}` Native Language Path to Data Control Page
 * `{privacyHref}` Privacy Policy Page, `{cookiesHref}` Cookie Policy Page in the current language path, `{refundHref}` Refund Policy in the current language path.
 *
 * These values either change with the language (path, card prices) or with the deployment (hostnames). Sticking them in a fixed sentence will cause issues.
 * There were three inconsistencies left after changing the price or domain name. The rendering layer was replaced, while the content layer only stated the changes.
 */
export type LegalToken =
  | 'host'
  | 'email'
  | 'dataControlsHref'
  | 'privacyHref'
  | 'cookiesHref'
  | 'refundHref';

/** Unrecognizable placeholders are left as they are: It's better to see `{foo}` on the page than to silently accept a legal commitment. */
export function fillLegalTokens(text: string, tokens: Record<LegalToken, string>): string {
  return text.replace(/\{(\w+)\}/gu, (raw: string, name: string) =>
    name in tokens ? tokens[name as LegalToken] : raw,
  );
}

/**
 * Body of text. Paragraphs and lists alternate on the same level (in the Chinese baseline, "acceptable use" is a paragraph with four lists).
 * Therefore, a section cannot be compressed into a single string array.
 *
 * `body` is listed in three languages up to `CopyOf<readonly string[]>`: A block must be in three languages.
 * Same number and order of entries; only entries with different numbers are considered omissions.
 *
 * In strings, only two inline tags are allowed: `<strong>` and `<a>`—they carry legal emphasis and contact information.
 * Breaking down into structured nodes makes the alignment of the three languages more difficult to verify. The rendering layer is injected with trusted static content.
 */
export interface LegalBlock {
  readonly kind: 'p' | 'ul';
  readonly body: CopyOf<readonly string[]>;
}

/** h3 Subblocks. All three languages share the same set of IDs and order. One less subblock in one language means one less external exposure. */
export interface LegalSubsection {
  readonly id: string;
  readonly heading: Copy;
  readonly blocks: readonly LegalBlock[];
}

/** h2 Paragraph. The id is the common framework for all three languages, and it is the only stable element for future anchor link purposes. */
export interface LegalSection {
  readonly id: string;
  readonly heading: Copy;
  readonly blocks: readonly LegalBlock[];
  readonly subsections?: readonly LegalSubsection[];
}

export interface LegalPage {
  readonly title: Copy;
  readonly description: Copy;
  readonly heading: Copy;
  /** Introduction below h1, before the first h2. */
  readonly intro: CopyOf<readonly string[]>;
  readonly sections: readonly LegalSection[];
}

const DICTIONARY_ADDITIONS: LegalBlock = {
  kind: 'p',
  body: {
    'zh-CN': [
      '文字写入你的应用后，Pressay 会短暂观察你对刚写入文字的修改，识别你改正的名字和词语，并自动添加到你的词典，方便下次语音输入时使用。你停止修改满 15 秒、切换到别处、清空输入框或按下回车时，观察就会结束。你可以随时在词典中删除这些词条。',
      '为了判断哪些词适合添加到你的词典，Pressay 会将刚写入的文字和判断所需的上下文，同时发送给 Amazon Bedrock 和阿里云百炼。上下文包括该输入框修改前后的完整内容，以及能获取到的应用名称。<strong>Pressay 自有服务器只在本次请求期间处理这些内容，绝不存储、不写入日志，也不用于模型训练。结果返回后立即丢弃。</strong>',
      '按阿里云百炼的默认政策，请求内容和处理结果通常最多保留 30 天，法律要求或服务安全需要时可能保留更久。Amazon Bedrock 可能为检测滥用而保留部分被标记的请求和结果，最长 30 天。<a href="https://www.alibabacloud.com/help/en/model-studio/data-retention-policy">阿里云百炼留存政策</a> · <a href="https://docs.aws.amazon.com/bedrock/latest/userguide/abuse-detection.html">Amazon Bedrock 滥用检测说明</a>',
    ],
    'en-US': [
      'After Pressay inserts text into your app, it briefly observes your edits to identify corrected names and words and automatically add them to your dictionary for future voice input. It stops observing when you go 15 seconds without making another edit, move elsewhere, clear the field, or press Enter. You can delete these entries from your dictionary at any time.',
      'To decide which words to add to your dictionary, Pressay sends the inserted text and the context needed for this check to both Amazon Bedrock and Alibaba Cloud Model Studio at the same time. This context includes the full contents of the field before and after your edits and the name of the app when available. <strong>Pressay’s own servers process this content only for the current request. They never store it, write it to logs, or use it for model training. They discard it as soon as the result is returned.</strong>',
      'Under Alibaba Cloud Model Studio’s default policy, request content and results are normally retained for up to 30 days. They may be kept longer when required by law or needed to protect the service. Amazon Bedrock may retain certain flagged requests and results for up to 30 days to detect abuse. <a href="https://www.alibabacloud.com/help/en/model-studio/data-retention-policy">Alibaba Cloud Model Studio data retention policy</a> · <a href="https://docs.aws.amazon.com/bedrock/latest/userguide/abuse-detection.html">Amazon Bedrock abuse detection</a>',
    ],
    'zh-TW': [
      '文字寫入你的 App 後，Pressay 會短暫觀察你對剛寫入文字的修改，辨識你改正的名字和詞語，並自動加入你的詞典，方便下次語音輸入時使用。你停止修改滿 15 秒、切換到別處、清空輸入框或按下 Return 時，觀察就會結束。你可以隨時在詞典中刪除這些詞條。',
      '為了判斷哪些詞適合加入你的詞典，Pressay 會將剛寫入的文字和判斷所需的上下文，同時傳送給 Amazon Bedrock 和阿里雲百煉。上下文包括該輸入框修改前後的完整內容，以及能取得的 App 名稱。<strong>Pressay 自有伺服器只在本次請求期間處理這些內容，絕不儲存、不寫入日誌，也不用於模型訓練。結果回傳後立即丟棄。</strong>',
      '依阿里雲百煉的預設政策，請求內容及處理結果通常最多保留 30 天，法律要求或服務安全需要時可能保留更久。Amazon Bedrock 可能為偵測濫用而保留部分遭標記的請求及結果，最長 30 天。<a href="https://www.alibabacloud.com/help/en/model-studio/data-retention-policy">阿里雲百煉留存政策</a> · <a href="https://docs.aws.amazon.com/bedrock/latest/userguide/abuse-detection.html">Amazon Bedrock 濫用偵測說明</a>',
    ],
  },
};

export const THIRD_PARTY_SERVICES = {
  id: 'third-party-services',
  heading: {
    'zh-CN': '第三方服务清单',
    'en-US': 'Third-party service list',
    'zh-TW': '第三方服務清單',
  },
  blocks: [
    {
      kind: 'ul',
      body: {
        'zh-CN': [
          '语音识别：设备优先连接你在设置中选择的服务，默认是 Soniox。首选连接失败时会尝试另一家。成功连接的 Soniox 或阿里云百炼直接接收语音和识别词条。',
          '整段录音识别：自动恢复（包括额度用尽后的备用识别）或从历史记录手动恢复文字时，ElevenLabs 接收从设备直接发送的整段录音（最长 9 分钟）与词典词条并转写。该服务默认保留音频和转录。',
          '文字整理：Amazon Web Services（Amazon Bedrock）和阿里云百炼接收完成请求所需的识别文字、词典词条、口述时读取的上下文，以及你选中要改写的文字。桌面上下文为当前应用与窗口中可取得的文字，手机上下文为当前输入框中光标前后的文字和你正在使用的应用标识。供应商的数据处理遵循其服务条款，我们要求它们对这些数据提供与本政策同等的保护。',
          '登录验证码邮件：Resend 接收你的邮箱地址与验证码。Resend 暂时无法发送时，由阿里云邮件推送接收相同数据并发送。',
          '处理地域：Soniox 在美国、阿里云百炼在中国北京进行实时语音识别。ElevenLabs 在美国转写整段录音。Amazon Bedrock 和阿里云百炼在美国整理文字。启用备用邮件服务时，阿里云邮件推送在新加坡处理登录验证码邮件。旧版官网曾使用 PostHog 的美国云服务进行访问统计。',
        ],
        'en-US': [
          'Speech recognition: Your device first connects to your preferred service in Settings, which defaults to Soniox. If that connection fails, it tries the other service. The connected service, Soniox or Alibaba Cloud Model Studio, receives your voice and recognition hints directly.',
          'Full-recording transcription: when text is recovered automatically (including fallback recognition after your quota is used up) or manually from History, ElevenLabs receives the full recording (up to 9 minutes) and dictionary words directly from your device and transcribes it. The service retains audio and transcripts by default.',
          'Text refinement: Amazon Web Services (Amazon Bedrock) and Alibaba Cloud Model Studio receive the recognized text, dictionary words, context read when you dictate, and text you select to rewrite as needed to complete your request. Desktop context is the text available in the current app and window; mobile context is the text before and after the cursor in the current field and the identifier of the app you are using. Provider data processing is governed by its service terms, and we require providers to protect this data at a level equal to this policy.',
          'Login code emails: Resend receives your email address and the code. If Resend is temporarily unable to send, Alibaba Cloud DirectMail receives the same data and sends the email instead.',
          'Processing locations: For live speech recognition, Soniox processes audio in the United States and Alibaba Cloud Model Studio processes it in Beijing, China. ElevenLabs transcribes full recordings in the United States. Amazon Bedrock and Alibaba Cloud Model Studio refine text in the United States. As the backup email service, Alibaba Cloud DirectMail processes login code emails in Singapore. An earlier version of the website used PostHog’s US cloud service for analytics.',
        ],
        'zh-TW': [
          '語音辨識：裝置優先連線至你在設定中選擇的服務，預設為 Soniox。首選連線失敗時會嘗試另一家。成功連線的 Soniox 或阿里雲百煉直接接收語音與辨識詞條。',
          '整段錄音辨識：自動復原（包括額度用盡後的備用辨識）或從歷史紀錄手動復原文字時，ElevenLabs 接收從裝置直接傳送的整段錄音（最長 9 分鐘）與詞典詞條並轉錄。該服務預設保留音訊和轉錄。',
          '文字整理：Amazon Web Services（Amazon Bedrock）與阿里雲百煉接收完成請求所需的辨識文字、詞典詞條、口述時讀取的上下文，以及你選取要改寫的文字。桌面上下文為目前 App 與視窗中可取得的文字，手機上下文為目前輸入框中游標前後的文字和你正在使用的 App 識別碼。供應商的資料處理遵循其服務條款，我們要求它們對這些資料提供與本政策同等的保護。',
          '登入驗證碼郵件：Resend 接收你的電子郵件地址與驗證碼。Resend 暫時無法傳送時，由阿里雲郵件推送接收相同資料並傳送。',
          '處理地區：Soniox 在美國、阿里雲百煉在中國北京進行即時語音辨識。ElevenLabs 在美國轉錄整段錄音。Amazon Bedrock 與阿里雲百煉在美國整理文字。啟用備援郵件服務時，阿里雲郵件推送在新加坡處理登入驗證碼郵件。舊版官網曾使用 PostHog 的美國雲端服務進行造訪統計。',
        ],
      },
    },
  ],
} satisfies LegalSubsection;

const PRIVACY: LegalPage = {
  title: {
    'zh-CN': '隐私政策 — Pressay',
    'en-US': 'Privacy policy — Pressay',
    'zh-TW': '隱私權政策 — Pressay',
  },
  description: {
    'zh-CN': 'Pressay 隐私政策：我们收集什么、怎么用、保存多久、你有哪些权利。',
    'en-US': 'What Pressay collects, how it is used, how long it is kept, and the rights you have.',
    'zh-TW': 'Pressay 隱私權政策：我們蒐集什麼、如何使用、保存多久，以及你擁有哪些權利。',
  },
  heading: {
    'zh-CN': '隐私政策',
    'en-US': 'Privacy policy',
    'zh-TW': '隱私權政策',
  },
  intro: {
    'zh-CN': [
      '本政策说明 Pressay（下称「我们」）在你使用 Pressay 应用与 {host} 网站时，如何收集、使用和保护你的信息。总原则是：只有你发起，Pressay 才处理你主动交给它的声音和文字；发起口述时，桌面可读取当前应用、窗口、网页信息与可取得的文字，手机只读取键盘当前输入框的前后文和你正在使用的应用标识，用于本次云端文字整理。取材受系统和应用限制，不截图、不记录击键；旁证随这条口述的历史记录保存在你的设备上，只在你主动发送反馈时上传；不进入词典。iOS 通过受保护的临时会话文件交接，随会话目录消费与清扫。新版桌面指令支持无选区生成正文；有选区时将原文作为本次写作素材，改写前再次比对。移动端仍按有无选区选择口述或指令；以及文字写入后短暂留意你对刚写入那段文字的修改，用来学到你独有的用词，学到的词都在词典页里，可以随时删除。逐条数据处理的技术细节见 <a href="{dataControlsHref}">数据控制</a>。',
    ],
    'en-US': [
      'This policy explains how Pressay (“we”) collects, uses, and protects your information when you use the Pressay apps and the {host} website. The governing rule is simple: Pressay processes only the audio and text you deliberately hand to it. When you start dictation, desktop can read the current app, window, available page information and text; mobile reads only the current keyboard field, its surrounding text and the identifier of the app you are using, for this dictation’s cloud text refinement. Availability depends on the system and app. No screenshots or keystroke logs are taken, and context is not added to the dictionary. It is saved on your device with that dictation’s history record and is uploaded only when you choose to send feedback. iOS hands it over in a protected temporary run file, removed through run consumption and cleanup. On the new desktop app, commands can create text without a selection; selected text supplies material for the current writing task and is checked again before replacement. Mobile still uses a selection to choose between dictation and commands. After insertion Pressay briefly watches the edits you make to the text it just wrote, to learn your own words, all of which you can delete on the dictionary page. For the technical detail of each processing step, see <a href="{dataControlsHref}">Data controls</a>.',
    ],
    'zh-TW': [
      '本政策說明 Pressay（以下稱「我們」）在你使用 Pressay App 與 {host} 網站時，如何蒐集、使用與保護你的資訊。總原則是：只有你發起，Pressay 才會處理你主動交給它的語音與文字；發起口述時，桌面可讀取目前 App、視窗、網頁資訊與可取得的文字，手機只讀取鍵盤目前輸入框的前後文和你正在使用的 App 識別碼，用於本次雲端文字整理。取材受系統和 App 限制，不擷取畫面、不記錄按鍵；旁證隨這則口述的歷史紀錄儲存在你的裝置上，只在你主動傳送意見回饋時上傳；不進入詞典。iOS 透過受保護的暫時會話檔案交接，隨會話目錄取用與清理。新版桌面指令支援無選取文字產生正文；有選取文字時將原文作為本次寫作素材，改寫前再次比對。行動端仍依有無選取文字選擇口述或指令；以及文字寫入後短暫留意你對剛寫入那段文字的修改，用來學到你獨有的用詞，學到的詞都在詞典頁裡，可以隨時刪除。逐條資料處理的技術細節請見 <a href="{dataControlsHref}">資料控制</a>。',
    ],
  },
  sections: [
    {
      id: 'collect',
      heading: { 'zh-CN': '我们收集什么', 'en-US': 'What we collect', 'zh-TW': '我們蒐集什麼' },
      blocks: [],
      subsections: [
        {
          id: 'account',
          heading: { 'zh-CN': '账户信息', 'en-US': 'Account information', 'zh-TW': '帳戶資訊' },
          blocks: [
            {
              kind: 'p',
              body: {
                'zh-CN': [
                  'Pressay 支持邮箱验证码登录，官网、桌面端与移动端也支持 Google 与 Apple 登录。选择这些方式时，相应供应商处理托管登录，Pressay 接收已验证邮箱与供应商账户标识，保存账户关联和条款、隐私同意版本，不保存 Google 或 Apple 令牌或密码。如果 Google 提供头像，Pressay 服务器会保存头像地址并缓存图片，用于在你的设备上显示，销户时一并删除。临时授权流程最多有效 10 分钟，领取票据与官网唤起票据最多有效 60 秒，到期清理；身份关联和同意记录随账户删除。',
                ],
                'en-US': [
                  'Pressay supports one-time email codes, with Google and Apple sign-in also available on the website, desktop, and mobile apps. The selected provider handles its hosted sign-in; Pressay receives your verified email and provider account identifier and stores the account link and accepted terms and privacy versions, never Google or Apple tokens or passwords. If Google provides a profile picture, Pressay stores its address and caches the image on our servers for display across your devices. We delete both when you delete your account. Temporary authorization flows expire within 10 minutes; sign-in tickets and website handoff tickets expire within 60 seconds and are cleaned up after expiry. Account links and consent records are deleted with your account.',
                ],
                'zh-TW': [
                  'Pressay 支援信箱驗證碼登入，官網、桌面端與行動端也支援 Google 與 Apple 登入。選擇這些方式時，相應供應商處理託管登入，Pressay 接收已驗證信箱與供應商帳戶識別碼，儲存帳戶關聯及條款、隱私同意版本，不儲存 Google 或 Apple 權杖或密碼。如果 Google 提供頭像，Pressay 伺服器會儲存頭像網址並快取圖片，供你的裝置顯示，刪除帳戶時一併移除。臨時授權流程最多有效 10 分鐘，領取票據與官網喚起票據最多有效 60 秒，到期清理；帳戶關聯和同意記錄隨帳戶刪除。',
                ],
              },
            },
          ],
        },
        {
          id: 'billing',
          heading: { 'en-US': 'Billing', 'zh-CN': '付款与财务资料', 'zh-TW': '付款與財務資料' },
          blocks: [
            {
              kind: 'p',
              body: {
                'en-US': [
                  'Stripe handles website and desktop payments; Apple and Google Play handle their respective in-app purchases. RevenueCat validates and synchronizes subscriptions using a random billing identifier and transaction data, without your Pressay email, voice, or text. Each provider processes payment data under its own privacy policy. Pressay does not store card numbers, CVCs, or Alipay credentials. We retain only necessary financial account links, transaction references, orders, subscription and service periods, amounts, tax details, legal acceptance versions, refunds, disputes, and processing records. We also count billing requests per account per minute to limit their frequency. We periodically clear counts older than one hour.',
                  'Deleting an account removes its login association and stops Stripe renewal; Apple and Google Play subscriptions must be cancelled in the original store and may continue charging otherwise; it does not delete legally required financial records. Restricted financial records are normally retained for seven years after the related transactions finish, and longer where legal obligations or holds require it. Completed operational tasks and minimal event records are retained for 90 days unless needed to support a financial decision. Anonymous cumulative monthly and annual paid-user counts are retained long term. These records are not used for marketing or to restore a deleted account.',
                ],
                'zh-CN': [
                  'Stripe 处理官网与桌面付款，Apple 和 Google Play 分别处理商店内购。RevenueCat 使用随机财务身份与交易资料验证和同步订阅，不接收 Pressay 邮箱、语音或正文。各供应商按其隐私政策处理付款资料。Pressay 不保存卡号、CVC 或支付宝凭据，仅保存必要的财务账户关联、交易引用、订单、订阅与服务期、金额、税务资料、法律确认版本、退款、争议及处理记录。我们按账户记录每分钟的账单请求次数用于限流，定期清理超过一小时的计数。',
                  '删除账户会解除登录关联并停止 Stripe 续扣；Apple 与 Google Play 订阅须在原商店取消，否则可能继续扣款，但不会删除依法需要保留的财务记录。受限财务记录通常保留至相关交易完结后 7 年；有其他法定义务或法律保全时延长。已完成运行任务和最小事件记录保留 90 天，财务决策所需记录按财务期限保留。匿名的月付和年付累计人数长期保留。这些记录不用于营销或恢复已删除账户。',
                ],
                'zh-TW': [
                  'Stripe 處理官網與桌面付款，Apple 與 Google Play 分別處理商店內購。RevenueCat 使用隨機財務身分與交易資料驗證及同步訂閱，不接收 Pressay 信箱、語音或正文。各供應商按其隱私政策處理付款資料。Pressay 不儲存卡號、CVC 或支付寶憑據，僅儲存必要的財務帳戶關聯、交易引用、訂單、訂閱與服務期、金額、稅務資料、法律確認版本、退款、爭議及處理記錄。我們按帳戶記錄每分鐘的帳單請求次數用於限流，定期清理超過一小時的計數。',
                  '刪除帳戶會解除登入關聯並停止 Stripe 續扣；Apple 與 Google Play 訂閱須在原商店取消，否則可能繼續扣款，但不會刪除依法需要保留的財務記錄。受限財務記錄通常保留至相關交易完結後 7 年；有其他法定義務或法律保全時延長。已完成執行任務與最小事件記錄保留 90 天，財務決策所需記錄按財務期限保留。匿名的月付與年付累計人數長期保留。這些記錄不用於行銷或恢復已刪除帳戶。',
                ],
              },
            },
          ],
        },
        {
          id: 'enterprise-inquiries',
          heading: { 'zh-CN': '企业咨询', 'zh-TW': '企業諮詢', 'en-US': 'Enterprise inquiries' },
          blocks: [
            {
              kind: 'p',
              body: {
                'zh-CN': [
                  '当你主动提交联系销售表单时，我们保存你的工作邮箱、公司名称、公司规模、预计用户数、职位、选填说明、提交语言和时间，仅用于评估企业需求和与你联系。资料存于 Pressay 服务端，由获授权的管理员查看；它独立于账户和订阅，不会因退出登录或删除应用账户而自动删除。你可以通过 {email} 联系我们请求删除咨询资料。',
                ],
                'zh-TW': [
                  '當你主動提交聯絡銷售表單時，我們儲存你的工作信箱、公司名稱、公司規模、預計使用者數、職位、選填說明、提交語言和時間，僅用於評估企業需求和與你聯絡。資料存於 Pressay 伺服器，由獲授權的管理員查看；它獨立於帳戶和訂閱，不會因登出或刪除應用程式帳戶而自動刪除。你可以透過 {email} 聯絡我們請求刪除諮詢資料。',
                ],
                'en-US': [
                  'When you submit the contact sales form, we store your work email, company name and size, expected user count, job title, optional message, language, and submission time only to assess your needs and contact you. This information is stored on Pressay servers and accessible to authorized administrators. It is separate from your account and subscription and is not automatically deleted when you sign out or delete your app account. Contact us at {email} to request deletion of inquiry information.',
                ],
              },
            },
          ],
        },
        {
          id: 'voice-and-text',
          heading: { 'zh-CN': '语音与文字', 'en-US': 'Voice and text', 'zh-TW': '語音與文字' },
          blocks: [
            {
              kind: 'p',
              body: {
                'zh-CN': [
                  '你点按语音快捷键后明确录制的音频；你主动交出的选区素材（如有），以及你说出的写作指令。新版桌面指令不要求选区。发起口述时，桌面可读取当前应用、窗口、网页信息与可取得的文字，手机只读取键盘当前输入框的前后文和你正在使用的应用标识，用于本次云端文字整理。取材受系统和应用限制，不截图、不记录击键；旁证随这条口述的历史记录保存在你的设备上，只在你主动发送反馈时上传；不进入词典。iOS 通过受保护的临时会话文件交接，随会话目录消费与清扫。选区用于本次指令处理；历史可在本机保存原选区、指令和结果，受历史保存时长与删除控制，云端不留存。请求会附带你词典里排序靠前的词条，用于让识别与整理采用你指定的写法。这些词条会随请求一并发送给所选的语音识别服务与文本处理服务；词条只含词形本身，不含你学到它的那段文字。实时音频凭短期、限会话授权直达语音识别服务，不经过 Pressay 应用服务器。macOS、Windows、iOS 与 Android 会在本机保存你确认录制的完整音频，供恢复文字；写入、复制或恢复文字成功后仍保存，按“保存历史”的选项保存，选择“永久”不会自动到期，选择“从不”会立即删除已有录音并停止保存新录音，可提前主动删除；应用关闭时，到期录音在下次启动清理。需要备用语音识别时，包括额度用尽，最长 9 分钟的整段录音会直接发送给音频处理供应商，音频不经过 Pressay 应用服务器。关闭历史时，本次任务录制的音频只在设备内存临时保留。移动端进程中断后不自动接续，可从本机录音手动重试。Pressay 服务端仅在完成本次整理或改写所需的时间内处理转录、选区与指令，不把它们写入 Pressay 内容数据库。',
                ],
                'en-US': [
                  'The audio you deliberately record by tapping the shortcut; the selected material you deliberately hand over, if any; and the writing instruction you speak. Commands on the new desktop app do not require a selection. When you start dictation, desktop can read the current app, window, available page information and text; mobile reads only the current keyboard field, its surrounding text and the identifier of the app you are using, for this dictation’s cloud text refinement. Availability depends on the system and app. No screenshots or keystroke logs are taken, and context is not added to the dictionary. It is saved on your device with that dictation’s history record and is uploaded only when you choose to send feedback. iOS hands it over in a protected temporary run file, removed through run consumption and cleanup. The selection is used for the current command. History can keep the original selection, instruction, and result on this device, subject to how long you choose to keep history and your deletion settings; the cloud does not keep them. A request carries the highest-ranked entries from your dictionary so that recognition and refinement use the spellings you specified; those entries are sent with the request to the selected speech-recognition and text-processing services; an entry carries only the word form itself, never the text you learned it from. Live audio goes directly to the speech-recognition provider under a short-lived, session-scoped grant, without passing through Pressay application servers. On macOS, Windows, iOS and Android, confirmed recordings are saved locally for recovery, including after text is successfully inserted, copied, or recovered. Recordings follow your Keep history setting: Forever keeps them without automatic expiry, and Never immediately deletes existing recordings and stops saving new ones. You can also delete them earlier. If the app is closed when they expire, they are removed when it next opens. When backup recognition is needed, including after your quota is used up, the complete recording of up to 9 minutes goes directly to the audio-processing provider without passing through Pressay application servers. With history off, the recorded audio stays in device memory only for the current task. Mobile does not automatically resume after its process is interrupted; you can retry from the local recording. Pressay’s servers process the transcript only for as long as the current refinement requires and never write it to Pressay’s content database.',
                ],
                'zh-TW': [
                  '你點按快速鍵後明確錄製的音訊；你主動交出的選取素材（如有），以及你說出的寫作指令。新版桌面指令不要求選取文字。發起口述時，桌面可讀取目前 App、視窗、網頁資訊與可取得的文字，手機只讀取鍵盤目前輸入框的前後文和你正在使用的 App 識別碼，用於本次雲端文字整理。取材受系統和 App 限制，不擷取畫面、不記錄按鍵；旁證隨這則口述的歷史紀錄儲存在你的裝置上，只在你主動傳送意見回饋時上傳；不進入詞典。iOS 透過受保護的暫時會話檔案交接，隨會話目錄取用與清理。選取範圍用於本次指令處理；歷史可在本機儲存原選取範圍、指令和結果，受歷史保存時間限與刪除控制，雲端不留存。請求會附帶你詞典裡排序靠前的詞條，讓辨識與整理採用你指定的寫法；這些詞條會隨請求一併傳送給所選的語音辨識服務與文字處理服務；詞條只含詞形本身，不含你學到它的那段文字。即時音訊憑短期、限 Session 的授權直達語音辨識服務，不經過 Pressay 應用伺服器。macOS、Windows、iOS 與 Android 會在本機儲存你確認錄製的完整音訊，供復原文字；寫入、複製或復原文字成功後仍保存，依「保存歷史紀錄」的選項保存，選擇「永久」不會自動到期，選擇「從不」會立即刪除既有錄音並停止儲存新錄音，可提前主動刪除；App 關閉時，到期錄音在下次啟動清理。需要備用語音辨識時，包括額度用完，最長 9 分鐘的整段錄音會直接傳送給音訊處理供應商，音訊不經過 Pressay 應用伺服器。關閉歷史紀錄時，本次任務錄製的音訊只在裝置記憶體暫時保留。行動端程式中斷後不自動接續，可從本機錄音手動重試。Pressay 伺服器僅在完成本次整理或改寫所需的時間內處理轉錄、選取範圍與指令，不會將它們寫入 Pressay 內容資料庫。',
                ],
              },
            },
            DICTIONARY_ADDITIONS,
          ],
        },
        {
          id: 'usage',
          heading: { 'zh-CN': '用量数据', 'en-US': 'Usage data', 'zh-TW': '用量資料' },
          blocks: [
            {
              kind: 'p',
              body: {
                'zh-CN': [
                  '每次使用的字数、时长与所用操作。用于计算额度和在应用内展示你的统计，不包含任何语音或文字内容。',
                ],
                'en-US': [
                  'The word count, duration, and operation of each use. We use it to calculate your quota and to show you your own statistics inside the app; it contains no voice or text content.',
                ],
                'zh-TW': [
                  '每次使用的字數、時長與所用操作。用於計算額度並在 App 內顯示你的統計，不包含任何語音或文字內容。',
                ],
              },
            },
          ],
        },
        {
          id: 'product-events',
          heading: {
            'zh-CN': '有限产品事件',
            'en-US': 'Limited product events',
            'zh-TW': '有限產品事件',
          },
          blocks: [
            {
              kind: 'p',
              body: {
                'zh-CN': [
                  '为了解 Pressay 是否可靠，我们会记录首次正式使用、开始输入或主窗口回到前台的活跃情况，以及语音任务结束时的成功或失败状态。这些记录包含平台与客户端版本、停止到交付及完整回复的耗时。我们还保存停止延迟诊断（任务关联编号、处理阶段耗时、字符数、模型标识、token 计数及固定错误码），保存 60 天并随账户删除，不包含音频、转录正文、输入框内容、应用标题或屏幕内容；只发送到 Pressay 服务，不接入第三方分析。 语音接续元数据（任务编号、时间点和执行标记）通常在一天后清理。指令结果只在服务进程内存短暂保留供本次接续，最多八秒。',
                ],
                'en-US': [
                  'To understand whether Pressay is reliable, we record first use, activity when starting input or bringing the main window to the foreground, and whether a voice task succeeded or failed when it ended. These records include the platform, client version, and elapsed time from stopping to delivery and the complete reply. We also keep stop latency diagnostics (task identifiers, processing times, character counts, model identifiers, token counts, and fixed error codes) for 60 days, deleting them with your account. These contain no audio, transcripts, field contents, application titles, or screen content. They go only to Pressay’s service, with no third-party analytics. Voice reconnection metadata (task identifiers, timestamps, and execution markers) is normally cleared after one day. Command results are held in server process memory for up to eight seconds so the same task can reconnect.',
                ],
                'zh-TW': [
                  '為了了解 Pressay 是否可靠，我們會記錄首次正式使用、開始輸入或主視窗回到前景的活躍情況，以及語音任務結束時的成功或失敗狀態。這些記錄包含平台與用戶端版本、停止到交付及完整回覆的耗時。我們還儲存停止延遲診斷（任務關聯編號、處理階段耗時、字元數、模型識別碼、token 計數與固定錯誤碼），保存 60 天並隨帳戶刪除，不包含音訊、轉錄正文、輸入框內容、App 標題或螢幕內容；只傳送至 Pressay 服務，不接入第三方分析。 語音接續中繼資料（任務編號、時間點與執行標記）通常在一天後清理。指令結果只在伺服器記憶體短暫保留供本次接續，最多八秒。',
                ],
              },
            },
          ],
        },
        {
          id: 'onboarding-survey',
          heading: { 'zh-CN': '引导问卷', 'en-US': 'Onboarding survey', 'zh-TW': '引導問卷' },
          blocks: [
            {
              kind: 'p',
              body: {
                'zh-CN': [
                  '桌面端首次设置结束前，Pressay 会问你是如何得知 Pressay 的、你的角色与所在行业。每题从固定选项中选一项，选「其他」时可以自填一句至多 28 个字符的说明；同时记下作答的平台与界面语言。答案存于你的账户，账户删除后一并删除。',
                ],
                'en-US': [
                  'Before first-time setup finishes on desktop, Pressay asks how you heard about Pressay, your role, and your industry. Each question takes a single answer from a fixed list; if you choose “Other”, you can add a short note of up to 28 characters. The platform and interface language you answered in are recorded with it. The answers are stored with your account and deleted together with it.',
                ],
                'zh-TW': [
                  '桌面端首次設定結束前，Pressay 會問你是如何得知 Pressay 的、你的角色與所屬產業。每題從固定選項中選一項，選「其他」時可以自填一句至多 28 個字元的說明；同時記下作答的平台與介面語言。答案存於你的帳戶，帳戶刪除後一併刪除。',
                ],
              },
            },
          ],
        },
        {
          id: 'feedback',
          heading: { 'zh-CN': '反馈', 'en-US': 'Feedback', 'zh-TW': '意見回饋' },
          blocks: [
            {
              kind: 'p',
              body: {
                'zh-CN': [
                  '你可以在历史记录里针对某一条口述主动发送反馈。发送时，Pressay 会把你写的反馈文字、这条记录的文字（整理结果，以及指令记录的原选区与指令）、目标应用名称、时长与状态、口述当时读取并随这条记录保存的上下文（桌面为应用、窗口与网页信息以及输入框和屏幕上可取得的文字，手机为应用与光标前后的文字），连同设备型号、系统与应用版本、界面语言、麦克风与权限状态一并发送到 Pressay 服务器。这条记录在本机保存有录音时，录音会随反馈一并上传；录音由你的设备直接上传到 Pressay 的私有存储，不经过应用服务器。反馈不包含其他历史记录或本机日志，发送时也不会重新读取你的屏幕。反馈与所附录音保存 90 天后删除，账户删除时一并删除；只用于排查问题与改进 Pressay，不用于训练任何模型，也不提供给第三方。你可以随时来信 {email} 要求提前删除。',
                ],
                'en-US': [
                  'In History you can choose to send feedback about a single dictation. When you send it, Pressay transmits to Pressay servers the feedback text you wrote, the text of that record (the refined result, plus the original selection and instruction for a command record), the target app name, duration and status, and the context that was read when you dictated and saved with that record (on desktop: app, window and web page information plus the text available in the input field and on screen; on mobile: the app and the text around the cursor), together with your device model, system and app versions, interface language, and microphone and permission status. If a recording of that record is saved on your device, it is uploaded together with the feedback; the recording is uploaded from your device directly to Pressay’s private storage without passing through the application server. Feedback does not include other history records or local logs, and sending it does not read your screen again. Feedback and any attached recording are deleted after 90 days and together with your account; they are used only to investigate problems and improve Pressay, are not used to train any model, and are not shared with third parties. You can email {email} at any time to ask for earlier deletion.',
                ],
                'zh-TW': [
                  '你可以在歷史紀錄裡針對某一則口述主動傳送意見回饋。傳送時，Pressay 會把你寫的回饋文字、這則紀錄的文字（整理結果，以及指令紀錄的原選取範圍與指令）、目標 App 名稱、時長與狀態、口述當時讀取並隨這則紀錄儲存的上下文（桌面為 App、視窗與網頁資訊，以及輸入框和螢幕上可取得的文字；手機為 App 與游標前後的文字），連同裝置型號、系統與 App 版本、介面語言、麥克風與權限狀態一併傳送到 Pressay 伺服器。這則紀錄在本機儲存有錄音時，錄音會隨意見回饋一併上傳；錄音由你的裝置直接上傳到 Pressay 的私有儲存空間，不經過應用伺服器。意見回饋不包含其他歷史紀錄或本機記錄，傳送時也不會重新讀取你的螢幕。意見回饋與所附錄音保存 90 天後刪除，帳戶刪除時一併刪除；只用於排查問題與改進 Pressay，不用於訓練任何模型，也不提供給第三方。你可以隨時來信 {email} 要求提前刪除。',
                ],
              },
            },
          ],
        },
        {
          id: 'website-logs',
          heading: {
            'zh-CN': '网站访问数据',
            'en-US': 'Website access data',
            'zh-TW': '網站造訪資料',
          },
          blocks: [
            {
              kind: 'p',
              body: {
                'zh-CN': [
                  '访问 {host} 会产生不含语音或口述内容的基础访问日志。官网统计仅保存页面访问和下载点击的汇总次数，详见 <a href="{cookiesHref}">Cookie 政策</a>。',
                ],
                'en-US': [
                  'Visits to {host} generate basic access logs without voice or dictation content. We keep only totals for page views and download clicks for website statistics. See our <a href="{cookiesHref}">Cookie policy</a> for details.',
                ],
                'zh-TW': [
                  '造訪 {host} 會產生不含語音或口述內容的基本存取記錄。官網統計只保留頁面造訪和下載點擊的彙總次數，詳見 <a href="{cookiesHref}">Cookie 政策</a>。',
                ],
              },
            },
          ],
        },
      ],
    },
    {
      id: 'how-we-use',
      heading: { 'zh-CN': '我们如何使用', 'en-US': 'How we use it', 'zh-TW': '我們如何使用' },
      blocks: [
        {
          kind: 'ul',
          body: {
            'zh-CN': [
              '提供识别、整理与翻译服务',
              '计算与执行你所在档位的用量额度',
              '发送登录验证码与必要的服务通知',
              '诊断故障与改进产品稳定性',
              '了解你是如何得知 Pressay 的、你的角色与所在行业，用于改进与推广产品',
            ],
            'en-US': [
              'Providing recognition, refinement, and translation',
              'Calculating and enforcing the usage quota of your plan',
              'Sending login codes and essential service messages',
              'Diagnosing failures and improving product reliability',
              'Understanding how you heard about Pressay, your role, and your industry, to improve and promote the product',
            ],
            'zh-TW': [
              '提供辨識、整理與翻譯服務',
              '計算並執行你所屬方案的用量額度',
              '傳送登入驗證碼與必要的服務訊息',
              '診斷故障並改善產品穩定性',
              '了解你是如何得知 Pressay 的、你的角色與所屬產業，用於改進與推廣產品',
            ],
          },
        },
        {
          kind: 'p',
          body: {
            'zh-CN': ['我们不会把你的内容用于训练 Pressay 的模型，也不会出售给任何第三方。'],
            'en-US': [
              'We do not use your content to train Pressay’s models, and we do not sell it to any third party.',
            ],
            'zh-TW': ['我們不會把你的內容用於訓練 Pressay 的模型，也不會出售給任何第三方。'],
          },
        },
      ],
    },
    {
      id: 'retention',
      heading: { 'zh-CN': '保存多久', 'en-US': 'How long we keep it', 'zh-TW': '保存多久' },
      blocks: [
        {
          kind: 'ul',
          body: {
            'zh-CN': [
              '<strong>语音与文字</strong>：音频不经过 Pressay 应用服务器，音频与正文不写入 Pressay 内容数据库。桌面录音供恢复文字，写入、复制或恢复文字成功后仍保存，按“保存历史”的选项保存，选择“永久”不会自动到期，选择“从不”会立即删除已有录音并停止保存新录音，可提前主动删除；应用关闭时，到期录音在下次启动清理。用于恢复的音频文件直接发送给音频处理供应商，不写入 AWS S3；识别结果先保存在本机，再用于文字整理。供应商的数据处理遵循其服务条款。',
              '<strong>账户、用量与引导问卷</strong>：在你的账户存续期间保存，账户删除后一并删除。必要的 Admin 审计事实保存，但你的邮箱会匿名化。<strong>产品分析</strong>：普通产品事件明细保存 60 天，首次正式使用记录随账户保存，用户每日活跃记录保存 13 个月；这些账户关联记录在销户时删除。不含账户标识的历史月活与注册周留存人数汇总长期保存。',
              '<strong>历史记录</strong>：只在你的设备上，由你自己的保存设置决定。',
            ],
            'en-US': [
              '<strong>Voice and text</strong>: audio does not pass through Pressay application servers, and audio and transcript content are not written to Pressay’s content database. Local recordings remain available for recovery after text is inserted, copied, or recovered. Recordings follow your Keep history setting: Forever keeps them without automatic expiry, and Never immediately deletes existing recordings and stops saving new ones. You can also delete them earlier. Expired recordings are removed while the app is running, or when it next opens. Audio files for recovery are sent directly to the audio-processing provider without being stored in AWS S3. Recognition results are saved locally before text refinement. Provider data processing is governed by its service terms.',
              '<strong>Account, usage, and onboarding survey answers</strong>: kept while your account exists and deleted together with it. Necessary Admin audit records are kept, but your email address is anonymized. <strong>Product analytics</strong>: ordinary event details are kept for 60 days, first-use records for the life of your account, and daily user activity for 13 months. These account-linked records are deleted when you delete your account. Historical monthly active-user counts and registration-week retention counts contain no account identifiers and are retained long term.',
              '<strong>History</strong>: stays only on your device, for as long as you choose to keep it.',
            ],
            'zh-TW': [
              '<strong>語音與文字</strong>：音訊不經過 Pressay 應用伺服器，音訊與正文不寫入 Pressay 內容資料庫。桌面錄音供復原文字，寫入、複製或復原文字成功後仍保存，依「保存歷史紀錄」的選項保存，選擇「永久」不會自動到期，選擇「從不」會立即刪除既有錄音並停止儲存新錄音，可提前主動刪除；App 關閉時，到期錄音在下次啟動清理。用於復原的音訊檔案直接傳送給音訊處理供應商，不寫入 AWS S3；辨識結果先儲存在本機，再用於文字整理。供應商的資料處理遵循其服務條款。',
              '<strong>帳戶、用量與引導問卷</strong>：在你的帳戶存續期間保存，帳戶刪除後一併刪除。必要的 Admin 稽核事實會保存，但你的信箱會匿名化。<strong>產品分析</strong>：一般產品事件明細保存 60 天，首次正式使用紀錄隨帳戶保存，使用者每日活躍紀錄保存 13 個月；這些可關聯帳戶的紀錄在刪除帳戶時清除。不含帳戶識別碼的歷史月活躍與註冊週留存人數彙總長期保存。',
              '<strong>歷史記錄</strong>：只留在你的裝置上，保存多久由你自己的設定決定。',
            ],
          },
        },
      ],
    },
    {
      id: 'third-parties',
      heading: { 'zh-CN': '第三方服务', 'en-US': 'Third-party services', 'zh-TW': '第三方服務' },
      blocks: [
        {
          kind: 'p',
          body: {
            'zh-CN': [
              '为提供语音识别和文字整理服务，我们会将完成请求所需的数据交由第三方 AI 服务商处理。具体信息见<a href="#third-party-services">《第三方服务清单》</a>。',
              '这些服务只获得完成对应请求所需的数据。移动端会在你首次使用语音前列出相关发送对象，并在你同意后才发送。',
            ],
            'en-US': [
              'To provide speech recognition and text refinement, we share the data needed to complete your request with third-party AI service providers. See the <a href="#third-party-services">Third-party service list</a> for details.',
              'Each service receives only the data needed for the corresponding request. On mobile, Pressay lists the relevant recipients before you first use voice and sends nothing until you agree.',
            ],
            'zh-TW': [
              '為提供語音辨識與文字整理服務，我們會將完成請求所需的資料交由第三方 AI 服務商處理。具體資訊見<a href="#third-party-services">《第三方服務清單》</a>。',
              '這些服務只取得完成對應請求所需的資料。行動版會在你首次使用語音前列出相關傳送對象，並在你同意後才傳送。',
            ],
          },
        },
      ],
      subsections: [THIRD_PARTY_SERVICES],
    },
    {
      id: 'security',
      heading: { 'zh-CN': '安全', 'en-US': 'Security', 'zh-TW': '安全' },
      blocks: [
        {
          kind: 'p',
          body: {
            'zh-CN': [
              '网络请求通过 TLS 加密传输，服务端只保存登录令牌的不可逆摘要。登录凭据保存在当前系统用户的私有应用数据目录，界面进程无法读取；我们对内部访问施加最小权限控制。',
            ],
            'en-US': [
              'Network requests are encrypted in transit with TLS, and the server stores only an irreversible digest of each session token. Login credentials are kept in the private application-data directory of the current system user, where the interface layer cannot read them, and internal access is granted on a least-privilege basis.',
            ],
            'zh-TW': [
              '網路請求以 TLS 加密傳輸，伺服器只儲存登入權杖的不可逆摘要。登入憑證儲存在目前系統使用者的私有 App 資料目錄，介面層無法讀取；我們對內部存取施以最小權限控管。',
            ],
          },
        },
      ],
    },
    {
      id: 'your-rights',
      heading: { 'zh-CN': '你的权利', 'en-US': 'Your rights', 'zh-TW': '你的權利' },
      blocks: [
        {
          kind: 'p',
          body: {
            'zh-CN': [
              '你可以在应用内查看用量、删除账户并清空本机历史。如需访问或更正账户信息，请写信到 <a href="mailto:{email}">{email}</a>。',
            ],
            'en-US': [
              'You can review your usage, delete your account, and clear local history inside the app. To request access to or correction of your account information, write to <a href="mailto:{email}">{email}</a>.',
            ],
            'zh-TW': [
              '你可以在 App 內查看用量、刪除帳戶並清空本機歷史。如需查閱或更正帳戶資訊，請來信 <a href="mailto:{email}">{email}</a>。',
            ],
          },
        },
      ],
    },
    {
      id: 'policy-changes',
      heading: {
        'zh-CN': '本政策的变更',
        'en-US': 'Changes to this policy',
        'zh-TW': '本政策的變更',
      },
      blocks: [
        {
          kind: 'p',
          body: {
            'zh-CN': ['政策更新时我们会修改本页顶部的更新日期；涉及实质性变化时会另行通知。'],
            'en-US': [
              'When this policy changes, we update the date shown at the top of this page; where the change is material, we also notify you separately.',
            ],
            'zh-TW': ['政策更新時，我們會修改本頁頂端的更新日期；涉及實質變更時會另行通知。'],
          },
        },
      ],
    },
  ],
};

const DATA_CONTROLS: LegalPage = {
  title: {
    'zh-CN': '数据控制 — Pressay',
    'en-US': 'Data controls — Pressay',
    'zh-TW': '資料控制 — Pressay',
  },
  description: {
    'zh-CN': '了解 Pressay 如何读取和处理语音与文字、自动添加词条，以及如何管理本机历史。',
    'en-US':
      'See how Pressay reads and processes voice and text, adds dictionary entries automatically, and lets you manage history on your device.',
    'zh-TW': '瞭解 Pressay 如何讀取與處理語音和文字、自動新增詞條，以及如何管理裝置上的歷史紀錄。',
  },
  heading: {
    'zh-CN': '数据控制',
    'en-US': 'Data controls',
    'zh-TW': '資料控制',
  },
  intro: {
    'zh-CN': [
      'Pressay 会用到麦克风，并在你确认上屏时把文字写入你正在用的应用。这一页把边界写清楚：Pressay 看得见什么、看不见什么、数据在哪一步被用到、之后去了哪里。一句话概括：<strong>你发起，Pressay 才看；你确认，Pressay 才做。</strong>',
    ],
    'en-US': [
      'Pressay uses your microphone, and when you confirm delivery it writes text into the app you are working in. This page states the boundary precisely: what Pressay can see, what it cannot, where your data is used, and where it goes afterwards. In one line: <strong>Pressay sees nothing until you start it, and does nothing until you confirm.</strong>',
    ],
    'zh-TW': [
      'Pressay 會用到麥克風，並在你確認寫入時把文字送進你正在使用的 App。本頁把邊界寫清楚：Pressay 看得見什麼、看不見什麼、資料在哪一步被用到、之後去了哪裡。一句話概括：<strong>你發起，Pressay 才看；你確認，Pressay 才做。</strong>',
    ],
  },
  sections: [
    {
      id: 'write-only-boundary',
      heading: {
        'zh-CN': '当前 Pressay 的默认边界：什么时候读、读什么',
        'en-US': 'The current Pressay boundary: when it reads, and what',
        'zh-TW': '目前 Pressay 的預設邊界：什麼時候讀、讀什麼',
      },
      blocks: [
        {
          kind: 'p',
          body: {
            'zh-CN': [
              'Pressay 默认只在你确认时写入文字；对目标应用的读取只有下面三条，其余一概不读：',
            ],
            'en-US': [
              'By default Pressay writes text only when you confirm; it reads from the target app in exactly the three ways below and in no other:',
            ],
            'zh-TW': [
              'Pressay 預設只在你確認時寫入文字；對目標 App 的讀取只有下面三條，其餘一概不讀：',
            ],
          },
        },
        {
          kind: 'ul',
          body: {
            'zh-CN': [
              '<strong>口述旁证。</strong>发起口述时，桌面可读取当前应用、窗口、网页信息与可取得的文字，手机只读取键盘当前输入框的前后文和你正在使用的应用标识，用于本次云端文字整理。取材受系统和应用限制，不截图、不记录击键；旁证随这条口述的历史记录保存在你的设备上，只在你主动发送反馈时上传；不进入词典。iOS 通过受保护的临时会话文件交接，随会话目录消费与清扫。',
              '<strong>选区用于这次指令。</strong>点按时读取原选区作为素材，写入前再次比对。Pressay 可将原选区、口述指令与结果保存在本机历史，保存与删除设置同样适用。',
              `<strong>写入后短暂留意修改。</strong>${DICTIONARY_ADDITIONS.body['zh-CN'][0]} <a href="#dictionary-learning">查看词典自动添加与云端处理</a>`,
            ],
            'en-US': [
              '<strong>Dictation context.</strong>When you start dictation, desktop can read the current app, window, available page information and text; mobile reads only the current keyboard field, its surrounding text and the identifier of the app you are using, for this dictation’s cloud text refinement. Availability depends on the system and app. No screenshots or keystroke logs are taken, and context is not added to the dictionary. It is saved on your device with that dictation’s history record and is uploaded only when you choose to send feedback. iOS hands it over in a protected temporary run file, removed through run consumption and cleanup.',
              '<strong>The selection is used for this command.</strong> Pressay reads the original selection when you tap and checks it again before insertion. History can keep the original selection, spoken instruction, and result on this device, subject to how long you choose to keep history and your deletion settings.',
              `<strong>Brief observation after insertion.</strong> ${DICTIONARY_ADDITIONS.body['en-US'][0]} <a href="#dictionary-learning">See automatic dictionary additions and cloud processing</a>`,
            ],
            'zh-TW': [
              '<strong>口述旁證。</strong>發起口述時，桌面可讀取目前 App、視窗、網頁資訊與可取得的文字，手機只讀取鍵盤目前輸入框的前後文和你正在使用的 App 識別碼，用於本次雲端文字整理。取材受系統和 App 限制，不擷取畫面、不記錄按鍵；旁證隨這則口述的歷史紀錄儲存在你的裝置上，只在你主動傳送意見回饋時上傳；不進入詞典。iOS 透過受保護的暫時會話檔案交接，隨會話目錄取用與清理。',
              '<strong>選取範圍用於這次指令。</strong>點按時讀取原選取範圍作為素材，寫入前再次比對。Pressay 可將原選取範圍、口述指令與結果儲存在本機歷史，保存與刪除設定同樣適用。',
              `<strong>寫入後短暫留意修改。</strong>${DICTIONARY_ADDITIONS.body['zh-TW'][0]} <a href="#dictionary-learning">查看詞典自動新增與雲端處理</a>`,
            ],
          },
        },
        {
          kind: 'p',
          body: {
            'zh-CN': [
              '写入侧只有一条显式路径：<strong>再次点按快捷键即确认直接写入</strong>。口述、翻译与指令模式都只写文字，不替你发送；改写只替换点按时冻结的那段选区，写回前会重读一次选区并逐字比对，不一致就不写，结果改进剪贴板与历史。新版桌面指令无选区也能生成；拟回复与创作保留素材，无法安全新增时完整展示供复制。Esc 只中止当前任务，不写入任何东西。本次云端处理会使用你交给 Pressay 的音频、可选的选区素材与指令，以及上文说明的口述旁证。桌面端使用系统辅助功能接口（AX/UIA）完成写入时，只读取交付所需的元数据——焦点是否存在、是否可编辑、是否为密码框等安全属性——以及点按那一刻的选中文字；写入之后的观察窗内另读取那一个输入框的正文与光标前后文，窗口结束即释放，不落盘、不进日志。',
            ],
            'en-US': [
              'There is exactly one explicit path on the write side: <strong>tapping the shortcut again confirms direct insert</strong>. Dictation, Translation, and Command modes only write text and never send it for you; a rewrite replaces only the selection frozen when you tapped, re-reads the selection before writing and compares it word for word, and if it no longer matches it writes nothing and the result goes to the clipboard and history instead. On the new desktop app, commands also create text without a selection. Replies and new writing preserve source material; if safe insertion is unavailable, the full result is offered for copying. Esc only aborts the current task and writes nothing. Cloud processing for this request uses the audio, optional selected material, and instruction you give Pressay, together with the dictation context described above. When the desktop app uses the system accessibility APIs (AX/UIA) to insert, it reads only the metadata delivery requires — whether a focused target exists, whether it is editable, whether it is a secure field — plus the selected text at the moment you tapped; during the observation window after insertion it additionally reads that one field’s text and the context around the cursor, released as soon as the window ends and never written to disk or logs.',
            ],
            'zh-TW': [
              '寫入側只有一條明確路徑：<strong>再次點按快速鍵即確認直寫</strong>。口述、翻譯與指令模式都只寫文字，不替你傳送；改寫只取代點按時凍結的那段選取範圍，寫回前會重讀一次選取範圍並逐字比對，不一致就不寫，結果改進剪貼簿與歷史。新版桌面指令無選取文字也能產生正文；擬回覆與創作保留素材，無法安全新增時完整顯示供複製。Esc 只中止目前任務，不寫入任何東西。本次雲端處理會使用你交給 Pressay 的音訊、可選的選取素材與指令，以及上文說明的口述旁證。桌面端使用系統輔助使用介面（AX/UIA）完成寫入時，只讀取交付所需的中繼資料——焦點是否存在、是否可編輯、是否為密碼欄位等安全屬性——以及點按那一刻的選取文字；寫入之後的觀察視窗內另讀取那一個輸入框的正文與游標前後文，視窗結束即釋放，不落盤、不進記錄。',
            ],
          },
        },
      ],
      subsections: [
        {
          id: 'future-context',
          heading: {
            'zh-CN': '未来的上下文能力',
            'en-US': 'Context capabilities in the future',
            'zh-TW': '未來的上下文能力',
          },
          blocks: [
            {
              kind: 'p',
              body: {
                'zh-CN': [
                  'Pressay 作为 AI 输入框可以在未来支持问答与任务，但不会把「更懂上下文」实现成后台偷偷读取。任何新增上下文都必须成为界面上可见、可撤销、与具体任务绑定的输入；当前候选没有这条读取路径。',
                ],
                'en-US': [
                  'As an AI composer, Pressay may support questions and tasks in the future, but “understanding more context” will never be implemented as silent background reading. Any new context must become an input that is visible in the interface, reversible, and bound to a specific task; the current candidate has no such reading path.',
                ],
                'zh-TW': [
                  'Pressay 作為 AI 輸入框，未來可以支援問答與任務，但不會把「更懂上下文」做成背景偷偷讀取。任何新增的上下文都必須成為介面上可見、可撤銷、且綁定具體任務的輸入；目前候選沒有這條讀取路徑。',
                ],
              },
            },
          ],
        },
      ],
    },
    {
      id: 'microphone',
      heading: {
        'zh-CN': '麦克风什么时候开着',
        'en-US': 'When the microphone is on',
        'zh-TW': '麥克風什麼時候開著',
      },
      blocks: [
        {
          kind: 'p',
          body: {
            'zh-CN': [
              '默认情况下，麦克风只在界面明确显示的语音输入期间工作。唯一例外是你明确开启的 iOS「随时语音」：主 App 最多 12 小时保持麦克风通道，系统麦克风指示与实时活动持续可见；待命音频在本机立即丢弃，不保存、不转写、不联网。点按会进入界面可见的连续口述，直到再次点按或点击停止。胶囊只在口述进行中出现，点击它只会结束或中止这一次，不会开始录音。任何用于降低首字延迟的短暂预采音都留在私有内存，只有点按确认后才进入正式处理。',
            ],
            'en-US': [
              'By default the microphone runs only during voice input that the interface visibly shows. The sole exception is iOS Always Ready, which you enable explicitly: the main app keeps the microphone channel open for up to 12 hours, the system microphone indicator and the Live Activity stay visible, and standby audio is discarded on the device immediately — never saved, never transcribed, never sent over the network. Tapping enters visible continuous dictation until you tap again or press stop. The capsule appears only while a dictation is running; clicking it only finishes or aborts that one and never starts recording. Any brief pre-roll audio used to cut first-word latency stays in private memory and enters real processing only after you confirm with a tap.',
            ],
            'zh-TW': [
              '預設情況下，麥克風只在介面明確顯示的語音輸入期間運作。唯一例外是你明確開啟的 iOS「隨時語音」：主 App 最多 12 小時保持麥克風通道，系統麥克風指示與即時動態持續可見；待命音訊在裝置上立即丟棄，不儲存、不轉寫、不連線傳送。點按會進入介面可見的連續口述，直到再次點按或點擊停止。膠囊只在口述進行中出現，點擊它只會結束或中止這一次，不會開始錄音。任何為了降低首字延遲而短暫預錄的音訊都留在私有記憶體，只有點按確認後才進入正式處理。',
            ],
          },
        },
      ],
    },
    {
      id: 'ownership-and-retention',
      heading: {
        'zh-CN': '数据归属与保存时间',
        'en-US': 'Ownership and how long data is kept',
        'zh-TW': '資料歸屬與保存時間',
      },
      blocks: [],
      subsections: [
        {
          id: 'no-content-database',
          heading: {
            'zh-CN': '内容不进 Pressay 的数据库',
            'en-US': 'Your content never enters Pressay’s database',
            'zh-TW': '內容不進 Pressay 的資料庫',
          },
          blocks: [
            {
              kind: 'p',
              body: {
                'zh-CN': [
                  '实时音频直达语音识别服务；桌面确认录制的完整音频在本机保存，供恢复文字；写入、复制或恢复文字成功后仍保存，按“保存历史”的选项保存，选择“永久”不会自动到期，选择“从不”会立即删除已有录音并停止保存新录音，可提前主动删除；应用关闭时，到期录音在下次启动清理。需要备用语音识别时，包括额度用尽，最长 9 分钟的整段录音会直接发送给音频处理供应商，音频不经过 Pressay 应用服务器。关闭历史时，本次任务录制的音频只在设备内存临时保留。识别结果先保存在本机；供应商的数据处理遵循其服务条款。除你主动发送的反馈外，转录文本与整理结果不写入 Pressay 内容数据库，只在当前请求所需时间内存在。云端还保存必要的付款与订阅记录，并持久化邮箱、账户与偏好、登录会话与邮箱验证记录、不含内容的用量与额度、有限产品事件、文件恢复任务元数据、停止延迟诊断、引导问卷答案、你主动发送的反馈及所附录音、用户每日活跃及匿名月活与注册周留存汇总、词典条目、口述通道票据的摘要、账户归属、兑换与有效期信息、管理操作的审计记录，以及用于防止重复处理的请求摘要——摘要只含请求编号、请求哈希与处理状态，不含任何音频或文字。生产日志不记录音频、转录正文、验证码、登录会话或模型 prompt；服务器访问日志会记录 IP 地址与浏览器标识等访问元数据，用于安全与故障排查。',
                ],
                'en-US': [
                  'Live audio goes directly to the speech-recognition provider. Confirmed local recordings remain available locally for recovery after text is inserted, copied, or recovered. Recordings follow your Keep history setting: Forever keeps them without automatic expiry, and Never immediately deletes existing recordings and stops saving new ones. You can also delete them earlier. Expired recordings are removed while the app is running, or when it next opens. When backup recognition is needed, including after your quota is used up, the complete recording of up to 9 minutes goes directly to the audio-processing provider without passing through Pressay application servers. With history off, the recorded audio stays in device memory only for the current task. Recognition results are saved locally first; provider data processing is governed by its service terms. Except for feedback you choose to send, transcripts and refined results are never written to Pressay’s content database and exist only for as long as the current request requires. The cloud persists necessary billing and subscription records, your email address, account and preferences, login sessions and email-verification records, content-free usage, limited product events, file-recovery task metadata, stop latency diagnostics, onboarding survey answers, feedback you choose to send and any attached recording, daily user activity and anonymous monthly activity and registration-week retention counts, dictionary entries, metadata for dictation channel tickets, including hashes, account ownership, redemption and expiry, administrative audit records, and a request digest used to prevent duplicate processing — that digest holds only a request id, a request hash, and a processing state, and no audio or text. Production logs record no audio, no transcripts, no verification codes, no sessions, and no model prompts; server access logs do record access metadata such as IP address and browser identification, for security and troubleshooting.',
                ],
                'zh-TW': [
                  '即時音訊直達語音辨識服務；桌面確認錄製的完整音訊在本機儲存，供復原文字；寫入、複製或復原文字成功後仍保存，依「保存歷史紀錄」的選項保存，選擇「永久」不會自動到期，選擇「從不」會立即刪除既有錄音並停止儲存新錄音，可提前主動刪除；App 關閉時，到期錄音在下次啟動清理。需要備用語音辨識時，包括額度用完，最長 9 分鐘的整段錄音會直接傳送給音訊處理供應商，音訊不經過 Pressay 應用伺服器。關閉歷史紀錄時，本次任務錄製的音訊只在裝置記憶體暫時保留。辨識結果先儲存在本機；供應商的資料處理遵循其服務條款。除你主動傳送的意見回饋外，轉錄文字與整理結果不寫入 Pressay 內容資料庫，只在當次請求所需的時間內存在。雲端還儲存必要的付款與訂閱記錄，並持久儲存信箱、帳戶與偏好、登入 Session 與信箱驗證記錄、不含內容的用量與額度、有限產品事件、檔案恢復任務中繼資料、停止延遲診斷、引導問卷答案、你主動傳送的意見回饋及所附錄音、使用者每日活躍及匿名月活躍與註冊週留存彙總、詞典條目、口述通道票據的雜湊、帳戶歸屬、兌換與有效期資訊、管理操作的稽核記錄，以及用於防止重複處理的請求摘要——摘要只含請求編號、請求雜湊與處理狀態，不含任何音訊或文字。正式環境記錄不會儲存音訊、轉錄正文、驗證碼、登入 Session 或模型 Prompt；伺服器存取記錄會記錄 IP 位址與瀏覽器識別等存取中繼資料，用於安全與故障排查。',
                ],
              },
            },
          ],
        },
        {
          id: 'no-training',
          heading: {
            'zh-CN': '不用于训练',
            'en-US': 'Never used for training',
            'zh-TW': '不用於訓練',
          },
          blocks: [
            {
              kind: 'p',
              body: {
                'zh-CN': [
                  'Pressay 不会用你的语音与文字训练模型。供应商如何处理收到的数据，见各自的政策。语音识别供应商的隐私政策链接列在应用内的语音服务设置中。',
                ],
                'en-US': [
                  'Pressay does not train models on your voice or text. Each provider’s policies describe how it handles the data it receives. Speech-recognition privacy policies are linked in the app’s speech-service settings.',
                ],
                'zh-TW': [
                  'Pressay 不會用你的語音與文字訓練模型。供應商如何處理收到的資料，請參閱各自的政策。語音辨識供應商的隱私政策連結列在 App 的語音服務設定中。',
                ],
              },
            },
          ],
        },
        {
          id: 'no-selling-no-tracking',
          heading: {
            'zh-CN': '不出售数据，不做跟踪',
            'en-US': 'No selling, no tracking',
            'zh-TW': '不出售資料，不做追蹤',
          },
          blocks: [
            {
              kind: 'p',
              body: {
                'zh-CN': [
                  '我们不出售用户数据，不做广告，也不做跨应用跟踪。本官网不使用广告或个性化 Cookie；官网只统计总访问量和下载点击数，具体见 <a href="{cookiesHref}">Cookie 政策</a>。Pressay 未来的商业化收入将来自软件服务，不来自用户信息——这不只是一句承诺，而是商业模式本身决定的。',
                ],
                'en-US': [
                  'We do not sell user data, run advertising, or track you across apps. This website uses no advertising or personalization cookies. Website statistics cover total page views and download clicks, as described in our <a href="{cookiesHref}">Cookie policy</a>. Pressay’s future revenue will come from software services, not from user information — that is not merely a promise; it follows from the business model itself.',
                ],
                'zh-TW': [
                  '我們不出售使用者資料，不做廣告，也不做跨 App 追蹤。本官網不使用廣告或個人化 Cookie；官網只統計總造訪量和下載點擊數，詳見 <a href="{cookiesHref}">Cookie 政策</a>。Pressay 未來的商業化收入將來自軟體服務，而非使用者資訊——這不只是一句承諾，而是商業模式本身決定的。',
                ],
              },
            },
          ],
        },
      ],
    },
    {
      id: 'processing-location',
      heading: {
        'zh-CN': '处理位置',
        'en-US': 'Where processing happens',
        'zh-TW': '處理位置',
      },
      blocks: [
        {
          kind: 'p',
          body: {
            'zh-CN': [
              '当前版本的语音识别与文本整理都在云端进行，因此需要联网。这是当前产品实现的一部分，不是本地处理能力的比较结论；我们把发送时机、临时处理和删除边界公开，并让输入与上屏始终由你触发。',
            ],
            'en-US': [
              'In the current version both speech recognition and text refinement run in the cloud, so a network connection is required. That is a property of the current implementation, not a comparative claim about on-device processing; we publish when data is sent, how it is processed temporarily, and where it is deleted, and both input and insertion remain triggered by you.',
            ],
            'zh-TW': [
              '目前版本的語音辨識與文字整理都在雲端進行，因此需要連線。這是目前產品實作的一部分，不是本機處理能力的比較結論；我們公開傳送時機、暫時處理與刪除邊界，並讓輸入與寫入始終由你觸發。',
            ],
          },
        },
      ],
    },
    {
      id: 'local-data',
      heading: {
        'zh-CN': '本机数据',
        'en-US': 'Data on your device',
        'zh-TW': '本機資料',
      },
      blocks: [],
      subsections: [
        {
          id: 'history-and-dictionary',
          heading: {
            'zh-CN': '历史与词典',
            'en-US': 'History and dictionary',
            'zh-TW': '歷史與詞典',
          },
          blocks: [
            {
              kind: 'p',
              body: {
                'zh-CN': [
                  '历史记录只留在你自己的设备上，不上传，也不会同步到你的其它设备。历史列表展示最终结果；指令详情另保存原选区与口述指令，和结果一同删除或过期。历史不另存口述中间版本；各端另有待恢复录音，失败或取消时可单独恢复或删除；录音与恢复文字按“保存历史”的选项保存，应用关闭时在下次启动清理。恢复得到的原文会先保存在本机以防再次丢失。整理失败时，会保住已经得到的文字，供你取回。词典条目会随账户同步到你的每台设备：云端只保有词形、误听形、来源、使用统计与删除标记，不保有任何正文。历史保存多久由你决定，设为「从不」会立刻永久删除已有记录、录音与恢复文字，并停止保存新录音；卸载是否同时删除本地数据取决于操作系统，不能把卸载当作可靠的数据删除方式。',
                ],
                'en-US': [
                  'History stays on your own device. It is not uploaded, and it is not synced to your other devices. The history list shows the final result. Command details also keep the original selection and spoken instruction; all expire or are deleted together. History does not keep intermediate dictation versions. Desktop also keeps failed or cancelled recordings for recovery, for as long as you choose to keep history and separate recovery and deletion controls. Expired recordings are removed while the app is running, or when it next opens. Recovered raw text is saved locally first to prevent another loss. If refinement fails, any recoverable text is kept so you can retrieve it. Dictionary entries do sync across your devices: the cloud holds only the word form, the misheard forms, the source, usage counts, and deletion markers — never any text. You decide how long history is kept; setting Keep history to Never deletes existing entries, recordings, and recovered text permanently and immediately, and stops saving new recordings. Whether uninstalling also removes local data depends on the operating system, so uninstalling is not a reliable way to delete data.',
                ],
                'zh-TW': [
                  '歷史記錄只留在你自己的裝置上，不會上傳，也不會同步到你的其他裝置。歷史列表顯示最終結果；指令詳情另儲存原選取範圍與口述指令，和結果一同刪除或到期。歷史不另存口述中間版本；各端另有待恢復錄音，失敗或取消時可單獨恢復或刪除；錄音與恢復文字依「保存歷史紀錄」的選項保存，App 關閉時在下次啟動清理。恢復取得的原文會先儲存在本機以防再次遺失。整理失敗時，會保存已取得的文字，方便你取回。詞典條目會隨帳戶同步到你的每一台裝置：雲端只保有詞形、誤聽形、來源、使用統計與刪除標記，不保有任何正文。歷史保存多久由你決定，設為「從不」會立即永久刪除既有記錄、錄音與恢復文字，並停止儲存新錄音；解除安裝是否同時刪除本機資料取決於作業系統，因此不能把解除安裝當成可靠的資料刪除方式。',
                ],
              },
            },
          ],
        },
        {
          id: 'dictionary-learning',
          heading: {
            'zh-CN': '词典条目从哪来',
            'en-US': 'Where dictionary entries come from',
            'zh-TW': '詞典條目從哪來',
          },
          blocks: [
            {
              kind: 'p',
              body: {
                'zh-CN': [
                  '你可以在词典页手动添加词条。词条在你的设备上建立，并随账户同步到其他设备。删除后，该词条不会再随请求发送。',
                ],
                'en-US': [
                  'You can add terms manually on the dictionary page. Entries are created on your device and sync to your other devices through your account. Deleted entries are no longer sent with requests.',
                ],
                'zh-TW': [
                  '你可以在詞典頁手動新增詞條。詞條在你的裝置上建立，並隨帳戶同步到其他裝置。刪除後，該詞條不會再隨請求傳送。',
                ],
              },
            },
            DICTIONARY_ADDITIONS,
          ],
        },
        {
          id: 'credentials',
          heading: {
            'zh-CN': '登录凭据',
            'en-US': 'Login credentials',
            'zh-TW': '登入憑證',
          },
          blocks: [
            {
              kind: 'p',
              body: {
                'zh-CN': [
                  '登录凭据写在当前系统用户的私有应用数据目录，应用内只有主进程能读到；界面层拿不到它。',
                ],
                'en-US': [
                  'Login credentials are written to the private application-data directory of the current system user. Inside the app, only the main process can read them; the interface layer cannot.',
                ],
                'zh-TW': [
                  '登入憑證寫在目前系統使用者的私有 App 資料目錄，App 內只有主程式讀得到；介面層拿不到它。',
                ],
              },
            },
          ],
        },
        {
          id: 'account-deletion',
          heading: {
            'zh-CN': '注销账户',
            'en-US': 'Deleting your account',
            'zh-TW': '刪除帳戶',
          },
          blocks: [
            {
              kind: 'p',
              body: {
                'zh-CN': [
                  '注销账户会立即结束服务，不会自动退款；Stripe 续扣会停止，Apple 与 Google Play 订阅须在原商店取消，否则可能继续扣款；解除财务账户的登录关联，依法需要保留的财务资料仍受限保留。注销账户会清理服务端的账户、登录会话、验证码、用量、产品事件、引导问卷答案、反馈及所附录音；必要的 Admin 审计事实保存，但邮箱会匿名化。为让设备在断网后确认删除，服务端保留注销回执，仅含已删除会话的凭据摘要和注销时间，不能用于登录。只有服务端确认成功后，应用才会清理本机登录状态、历史和词典。如果应用无法确认本机数据已清除，会在此设备上提示你重试。',
                ],
                'en-US': [
                  'Deleting your account immediately ends service without an automatic refund. Stripe renewal is stopped; Apple and Google Play subscriptions must be cancelled in the original store and may continue charging otherwise. Financial records lose their login association and remain restricted where legally required. Deleting your account clears the server-side account, login sessions, verification codes, usage, product events, onboarding survey answers, feedback and attached recordings; necessary Admin audit records are kept with the email address anonymized. To let your device confirm deletion after a lost connection, we keep a deletion receipt containing only a digest of the deleted session token and the deletion time. It cannot be used to sign in. Only after the server confirms success does the app clear local login state, history, and dictionary. If the app cannot confirm that local data was cleared, it prompts you to retry on that device.',
                ],
                'zh-TW': [
                  '刪除帳戶會立即結束服務，不會自動退款；Stripe 續扣會停止，Apple 與 Google Play 訂閱須在原商店取消，否則可能繼續扣款；解除財務帳戶的登入關聯，依法需要保留的財務資料仍受限保留。刪除帳戶會清理伺服器端的帳戶、登入 Session、驗證碼、用量、產品事件、引導問卷答案、意見回饋及所附錄音；必要的 Admin 稽核事實會保存，但信箱會匿名化。為了讓裝置在斷線後確認刪除，伺服器保留刪除回執，僅含已刪除工作階段的憑證摘要和刪除時間，不能用於登入。只有伺服器確認成功後，App 才會清理本機登入狀態、歷史與詞典。如果 App 無法確認本機資料已清除，會在此裝置上提示你重試。',
                ],
              },
            },
          ],
        },
      ],
    },
    {
      id: 'third-parties',
      heading: { 'zh-CN': '第三方', 'en-US': 'Third parties', 'zh-TW': '第三方' },
      blocks: [
        {
          kind: 'p',
          body: {
            'zh-CN': [
              'Pressay 使用第三方的语音识别与大语言模型服务来完成识别和整理。发送的数据取决于你使用的功能。词典自动添加所发送的内容和供应商留存期限见本页的词典说明。供应商会随服务调整而变化，重大变更会在本页更新。',
            ],
            'en-US': [
              'Pressay uses third-party speech-recognition and large-language-model services to perform recognition and refinement. The data we send depends on the feature you use. See the dictionary section on this page for what automatic additions send and how long providers may keep it. Providers change as the service evolves; material changes are published on this page.',
            ],
            'zh-TW': [
              'Pressay 使用第三方的語音辨識與大型語言模型服務來完成辨識與整理。傳送的資料取決於你使用的功能。詞典自動新增所傳送的內容和供應商保留期限，請參閱本頁的詞典說明。供應商會隨服務調整而變動，重大變更會在本頁更新。',
            ],
          },
        },
      ],
    },
    {
      id: 'contact',
      heading: { 'zh-CN': '联系我们', 'en-US': 'Contact us', 'zh-TW': '聯絡我們' },
      blocks: [
        {
          kind: 'p',
          body: {
            'zh-CN': ['对数据处理有任何疑问，写信到 <a href="mailto:{email}">{email}</a>。'],
            'en-US': [
              'If you have any question about how we handle data, write to <a href="mailto:{email}">{email}</a>.',
            ],
            'zh-TW': ['對資料處理有任何疑問，請來信 <a href="mailto:{email}">{email}</a>。'],
          },
        },
      ],
    },
  ],
};

const TERMS: LegalPage = {
  title: {
    'zh-CN': '服务条款 — Pressay',
    'en-US': 'Terms of service — Pressay',
    'zh-TW': '服務條款 — Pressay',
  },
  description: {
    'zh-CN': '使用 Pressay 应用与服务的条款。',
    'en-US': 'Terms for using the Pressay apps and service.',
    'zh-TW': '使用 Pressay App 與服務的條款。',
  },
  heading: {
    'zh-CN': '服务条款',
    'en-US': 'Terms of service',
    'zh-TW': '服務條款',
  },
  intro: {
    'zh-CN': ['使用 Pressay 即表示你同意以下条款。'],
    'en-US': ['By using Pressay, you agree to these terms.'],
    'zh-TW': ['使用 Pressay 即表示你同意以下條款。'],
  },
  sections: [
    {
      id: 'service',
      heading: { 'zh-CN': '服务内容', 'en-US': 'The service', 'zh-TW': '服務內容' },
      blocks: [
        {
          kind: 'p',
          body: {
            'zh-CN': [
              'Pressay 提供 macOS、Windows、iOS 与 Android 上的语音输入服务：把你交给它的语音与文字整理成可直接使用的文字。识别与整理在云端完成，因此需要网络连接。',
            ],
            'en-US': [
              'Pressay provides voice input on macOS, Windows, iOS, and Android: it turns the speech and text you hand to it into text you can use directly. Recognition and refinement run in the cloud, so a network connection is required.',
            ],
            'zh-TW': [
              'Pressay 在 macOS、Windows、iOS 與 Android 上提供語音輸入服務：把你交給它的語音與文字整理成可直接使用的文字。辨識與整理在雲端完成，因此需要網路連線。',
            ],
          },
        },
      ],
    },
    {
      id: 'accounts',
      heading: { 'zh-CN': '账户', 'en-US': 'Accounts', 'zh-TW': '帳戶' },
      blocks: [
        {
          kind: 'p',
          body: {
            'zh-CN': [
              '账户以邮箱标识，通过一次性验证码、Google 或 Apple 登录。你需要对经由你邮箱进行的操作负责。发现账户被他人使用时请尽快联系我们。',
            ],
            'en-US': [
              'An account is identified by an email address and signed in with a one-time code, Google, or Apple. You are responsible for actions taken through your email address. If you find that someone else is using your account, contact us as soon as possible.',
            ],
            'zh-TW': [
              '帳戶以信箱識別，透過一次性驗證碼、Google 或 Apple 登入。你必須為經由你的信箱所進行的操作負責。發現帳戶遭他人使用時，請儘速聯絡我們。',
            ],
          },
        },
      ],
    },
    {
      id: 'acceptable-use',
      heading: { 'zh-CN': '可接受的使用', 'en-US': 'Acceptable use', 'zh-TW': '可接受的使用' },
      blocks: [
        {
          kind: 'p',
          body: {
            'zh-CN': ['你同意不将 Pressay 用于：'],
            'en-US': ['You agree not to use Pressay:'],
            'zh-TW': ['你同意不將 Pressay 用於：'],
          },
        },
        {
          kind: 'ul',
          body: {
            'zh-CN': [
              '违反所在地法律法规的用途',
              '在未获得同意的情况下录制他人对话',
              '试图规避额度限制、逆向或干扰服务正常运行',
              '自动化地大批量调用，超出个人正常使用范围',
            ],
            'en-US': [
              'For any purpose that breaks the laws or regulations where you are',
              'To record other people’s conversations without their consent',
              'To circumvent quota limits, reverse-engineer the service, or interfere with its normal operation',
              'To make automated, high-volume requests beyond normal personal use',
            ],
            'zh-TW': [
              '違反所在地法律法規的用途',
              '在未取得同意的情況下錄製他人對話',
              '試圖規避額度限制、逆向工程或干擾服務正常運作',
              '以自動化方式大量呼叫，超出個人正常使用範圍',
            ],
          },
        },
      ],
    },
    {
      id: 'your-content',
      heading: { 'zh-CN': '你的内容', 'en-US': 'Your content', 'zh-TW': '你的內容' },
      blocks: [
        {
          kind: 'p',
          body: {
            'zh-CN': [
              '你说出与写下的内容归你所有。我们不会主张任何权利，也不会将其用于训练模型。为了提供服务，你授予我们在处理这一次请求所必需的范围内使用它的权限，处理完即终止。',
            ],
            'en-US': [
              'What you say and write remains yours. We claim no rights over it and do not use it to train models. To provide the service, you grant us permission to use it only to the extent necessary to process the current request; that permission ends when the request ends.',
            ],
            'zh-TW': [
              '你說出與寫下的內容歸你所有。我們不會主張任何權利，也不會將其用於訓練模型。為了提供服務，你授予我們在處理這一次請求所必需的範圍內使用它的權限，處理完畢即終止。',
            ],
          },
        },
      ],
    },
    {
      id: 'plans-and-allowance',
      heading: { 'zh-CN': '方案与额度', 'en-US': 'Plans and quotas', 'zh-TW': '方案與額度' },
      blocks: [
        {
          kind: 'p',
          body: {
            'zh-CN': [
              FREE_ALLOWANCE['zh-CN'],
              '在开放 Pro 订阅的地区，Pro 仅提供按月或按年自动续订的方案。通过官网、桌面端或从官网下载的 Android 应用订阅时，由 Stripe 收款。iOS 版通过 App Store 订阅，从 Google Play 安装的 Android 版通过 Google Play 订阅。确认购买前，页面会显示所选渠道的应付总额。各商店的当地价格可能不同。',
              '正式收费开始时，公测 Pro 停止领取，已领取的公测权益也同时结束。',
            ],
            'en-US': [
              FREE_ALLOWANCE['en-US'],
              'Where available, Pro is offered only as a monthly or annual auto-renewing subscription. Stripe handles purchases on the website, in the desktop app, and in the Android app downloaded from our website. On iOS, subscribe through the App Store. If you installed the Android app from Google Play, subscribe through Google Play. You’ll see the total before confirming your purchase. Local prices may vary by store.',
              'When paid subscriptions launch, you can no longer claim beta Pro, and previously claimed beta access ends.',
            ],
            'zh-TW': [
              FREE_ALLOWANCE['zh-TW'],
              '在開放 Pro 訂閱的地區，Pro 僅提供按月或按年自動續訂的方案。透過官網、桌面版或從官網下載的 Android 應用程式訂閱時，由 Stripe 收款。iOS 版透過 App Store 訂閱，從 Google Play 安裝的 Android 版透過 Google Play 訂閱。確認購買前，頁面會顯示所選通路的應付總額。各商店的當地價格可能不同。',
              '正式收費開始時，公測 Pro 停止領取，已領取的公測權益也同時結束。',
            ],
          },
        },
      ],
    },
    {
      id: 'subscription-and-refunds',
      heading: {
        'en-US': 'Subscriptions and refunds',
        'zh-CN': '订阅与退款',
        'zh-TW': '訂閱與退款',
      },
      blocks: [
        {
          kind: 'p',
          body: {
            'en-US': [
              'Manage or cancel renewal through the original payment provider using Billing. Period changes and cancellations take effect at the next period boundary; the paid period stays unchanged. Failed renewal does not extend paid access. Deleting your account immediately ends service without an automatic refund. Stripe renewal is stopped; Apple and Google Play subscriptions must be cancelled in the original store and may continue charging otherwise.',
              'Except for the cases below or where required by applicable law, we do not offer a general no-questions-asked refund or automatically refund cancellations or unused time. If special circumstances or legal requirements cause us to stop providing service before a prepaid fixed term ends, we refund the prepaid amount for the unfulfilled portion. If we verify that the same amount due was charged more than once, we refund the duplicate charges. Apple and Google Play purchases follow the original store’s refund process. Mandatory consumer rights remain protected. See the <a href="{refundHref}">refund policy</a>.',
            ],
            'zh-CN': [
              '可从账单页进入原购买渠道管理或取消续订。周期切换和取消在当期结束时生效，当前已付服务期保持不变。续费失败不延长已付权益。删除账户将立即结束服务，不会自动退款。Stripe 续扣会停止，Apple 与 Google Play 订阅须在原商店取消，否则可能继续扣款。',
              '除下述情形及适用法律另有要求外，我们不提供常规无理由退款，也不因取消订阅或未使用时长自动退款。若因特殊情况或法律要求，我们在已付固定服务期结束前停止提供服务，将退还预付但未履约部分的金额。若经核实，同一笔应付费用被重复扣款，我们将退还重复扣除的金额。Apple 与 Google Play 购买适用原商店退款流程，强制性消费者权利不受影响。详见<a href="{refundHref}">退款政策</a>。',
            ],
            'zh-TW': [
              '可從帳單頁進入原購買通路管理或取消續訂。週期切換與取消在當期結束時生效，目前已付服務期保持不變。續費失敗不延長已付權益。刪除帳戶將立即結束服務，不會自動退款。Stripe 續扣會停止，Apple 與 Google Play 訂閱須在原商店取消，否則可能繼續扣款。',
              '除下述情形及適用法律另有要求外，我們不提供一般無理由退款，也不因取消訂閱或未使用時長自動退款。若因特殊情況或法律要求，我們在已付固定服務期結束前停止提供服務，將退還預付但未履約部分的金額。若經核實，同一筆應付費用被重複扣款，我們將退還重複扣除的金額。Apple 與 Google Play 購買適用原商店退款流程，強制性消費者權利不受影響。詳見<a href="{refundHref}">退款政策</a>。',
            ],
          },
        },
      ],
    },
    {
      id: 'availability',
      heading: {
        'zh-CN': '服务变更与中断',
        'en-US': 'Changes and interruptions',
        'zh-TW': '服務變更與中斷',
      },
      blocks: [
        {
          kind: 'p',
          body: {
            'zh-CN': [
              '我们可能会调整、暂停或终止服务的部分功能。重大变更会提前通知。服务依赖第三方供应商，可能出现不可预期的中断。',
            ],
            'en-US': [
              'We may change, suspend, or discontinue parts of the service. We give notice of material changes in advance. The service depends on third-party providers and may be interrupted unpredictably.',
            ],
            'zh-TW': [
              '我們可能調整、暫停或終止服務的部分功能。重大變更會提前通知。服務仰賴第三方供應商，可能出現無法預期的中斷。',
            ],
          },
        },
      ],
    },
    {
      id: 'disclaimer',
      heading: { 'zh-CN': '免责', 'en-US': 'Disclaimer', 'zh-TW': '免責' },
      blocks: [
        {
          kind: 'p',
          body: {
            'zh-CN': [
              'Pressay 按「现状」提供。语音识别与文本改写会出错，在把结果用于重要场合之前请自行核对。在法律允许的最大范围内，我们不对因使用或无法使用本服务造成的间接损失承担责任。',
            ],
            'en-US': [
              'Pressay is provided “as is”. Speech recognition and text rewriting make mistakes; check the result yourself before relying on it for anything important. To the maximum extent permitted by law, we are not liable for indirect loss arising from the use of, or the inability to use, this service.',
            ],
            'zh-TW': [
              'Pressay 依「現狀」提供。語音辨識與文字改寫會出錯，將結果用於重要場合之前請自行核對。在法律允許的最大範圍內，我們不對因使用或無法使用本服務所造成的間接損失負責。',
            ],
          },
        },
      ],
    },
    {
      id: 'contact',
      heading: { 'zh-CN': '联系', 'en-US': 'Contact', 'zh-TW': '聯絡我們' },
      blocks: [
        {
          kind: 'p',
          body: {
            'zh-CN': ['<a href="mailto:{email}">{email}</a>'],
            'en-US': ['<a href="mailto:{email}">{email}</a>'],
            'zh-TW': ['<a href="mailto:{email}">{email}</a>'],
          },
        },
      ],
    },
  ],
};

export const LEGAL_PAGES: Record<LegalKind, LegalPage> = {
  cookies: COOKIES,
  privacy: PRIVACY,
  terms: TERMS,
  'data-controls': DATA_CONTROLS,
};
