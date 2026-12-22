import type { Copy } from './locale-copy';

// Keep the provider disclosures consistent across policy, trust and help pages.
export const DICTATION_PROCESSING: Copy = {
  'zh-CN':
    'Pressay 在云端整理普通口述时，Amazon Web Services（Amazon Bedrock）和阿里云百炼可同时收到转写文字、词典拼写提示和本次所需的上下文。',
  'en-US':
    'Pressay processes your dictation in the cloud. Amazon Web Services (Amazon Bedrock) and Alibaba Cloud Model Studio may receive the transcript, dictionary hints and relevant context at the same time.',
  'zh-TW':
    'Pressay 在雲端整理一般口述時，Amazon Web Services（Amazon Bedrock）和阿里雲百煉可同時收到轉錄文字、詞典拼寫提示和這次所需的上下文。',
};

export const DICTIONARY_REQUEST: Copy = {
  'zh-CN':
    '普通口述直接写入后，如果你小幅修改了这段文字，设备可能向 Pressay 发送写入的文字和两份局部文字快照。快照包含修改前后光标附近的文字。输入框较短时，快照可能包含框内全部文字。在支持读取选区的平台上，快照还可能包含选中的内容。鸿蒙键盘检测到选区时会结束观察，不会为学词读取选中的文字，此时可能使用最后一份有效快照。设备还可能发送可获取的应用名称和应用标识符。',
  'en-US':
    'If you make a small edit after Pressay inserts your dictation directly, your device may send Pressay the inserted text and two snapshots of nearby text before and after your edit. Each snapshot includes text around the cursor. In a short field, it may include the entire text. On platforms that support reading the selection, snapshots may also include selected text. On HarmonyOS, the keyboard stops checking for edits when it detects a selection. It does not read selected text for word learning. Pressay may then use the last valid snapshot. Your device may also send the app name and app identifier when available.',
  'zh-TW':
    '一般口述直接寫入後，如果你小幅修改了這段文字，裝置可能向 Pressay 傳送寫入的文字和兩份局部文字快照。快照包含修改前後游標附近的文字。輸入欄位較短時，快照可能包含欄位內的全部文字。在支援讀取選取範圍的平台上，快照還可能包含選取的內容。鴻蒙鍵盤偵測到選取範圍時會結束觀察，不會為了學習用詞而讀取選取的文字，此時可能使用最後一份有效快照。裝置還可能傳送可取得的 App 名稱和 App 識別碼。',
};

export const DICTIONARY_RECIPIENTS: Copy = {
  'zh-CN':
    '为判断哪些词适合加入词典，Pressay 会把写入的文字、修改前后的局部文字快照和可获取的应用名称交给 Amazon Bedrock。只有未能取得有效结果时，阿里云百炼才可能收到相同内容。Pressay 不向这两家服务商转交本次学词请求中的应用标识符。',
  'en-US':
    'To identify words for your dictionary, Pressay sends Amazon Bedrock the inserted text, snapshots of nearby text before and after the edit, and the app name when available. Alibaba Cloud Model Studio may receive the same content only if Pressay cannot obtain a valid result. Pressay does not forward the app identifier from this dictionary request to either provider.',
  'zh-TW':
    '為了判斷哪些詞適合加入詞典，Pressay 會把寫入的文字、修改前後的局部文字快照和可取得的 App 名稱交給 Amazon Bedrock。只有未能取得有效結果時，阿里雲百煉才可能收到相同內容。Pressay 不會將這次學詞請求中的 App 識別碼轉交給這兩家服務商。',
};

export const SERVICE_EMAILS: Copy = {
  'zh-CN':
    'Resend 接收你的邮箱地址和相应的邮件内容，用于发送登录或删除账户时验证身份所需的验证码，以及必要的隐私政策更新通知。Resend 暂时无法发送时，阿里云邮件推送可能接收相同数据并代为发送。',
  'en-US':
    'Resend receives your email address and the message content to deliver codes for sign-in and identity verification before account deletion, as well as necessary privacy policy updates. If Resend cannot deliver a message, Alibaba Cloud DirectMail may receive the same data to send it instead.',
  'zh-TW':
    'Resend 接收你的電子郵件地址和相應的郵件內容，用來傳送登入和刪除帳戶時再次驗證身分的驗證碼，以及必要的隱私權政策更新通知。Resend 暫時無法傳送時，阿里雲郵件推送可能接收相同資料並代為傳送。',
};
