/** Only stable local keys cross the failure boundary. Transport details never enter keyboard copy. */
export const VOICE_FAILURES = {
  streamLost: {
    'en-US': 'Speech recognition disconnected. Try again.',
    'zh-CN': '语音识别连接中断，请重试',
    'zh-TW': '語音辨識連線中斷，請重試',
  },
  channelLost: {
    'en-US': 'Lost connection to Pressay. Try again.',
    'zh-CN': '与 Pressay 的连接中断，请重试',
    'zh-TW': '與 Pressay 的連線中斷，請重試',
  },
  offline: {
    'en-US': 'Check your network connection',
    'zh-CN': '网络不可用，请检查网络后重试',
    'zh-TW': '網路無法使用，請檢查連線後重試',
  },
  signIn: {
    'en-US': 'Open Pressay to sign in',
    'zh-CN': '请先打开 Pressay 登录',
    'zh-TW': '請先開啟 Pressay 登入',
  },
  consent: {
    'en-US': 'Confirm data sharing in Pressay to use voice',
    'zh-CN': '请先打开 Pressay 完成数据发送同意',
    'zh-TW': '請先開啟 Pressay 同意傳送資料',
  },
  encodingUnavailable: {
    'en-US': 'Audio encoding is unavailable',
    'zh-CN': '音频编码不可用',
    'zh-TW': '音訊編碼無法使用',
  },
  microphone: {
    'en-US': 'Allow microphone access in Pressay',
    'zh-CN': '无法使用麦克风：请在 Pressay 里允许麦克风权限',
    'zh-TW': '請在 Pressay 允許使用麥克風',
  },
  accountChanged: {
    'en-US': 'Account changed. Try again.',
    'zh-CN': '账户已变化，请重试',
    'zh-TW': '帳戶已變更，請重試',
  },
  connectTimeout: {
    'en-US': 'Connection timed out. Try again.',
    'zh-CN': '连接超时，请重试',
    'zh-TW': '連線逾時，請重試',
  },
  connection: {
    'en-US': 'Could not connect to Pressay. Try again later.',
    'zh-CN': '无法连接 Pressay，请稍后重试',
    'zh-TW': '無法連線到 Pressay，請稍後重試',
  },
  refineTimeout: {
    'en-US': 'Formatting timed out. Try again.',
    'zh-CN': '整理超时，请重试',
    'zh-TW': '整理逾時，請重試',
  },
  send: {
    'en-US': 'Could not send audio. Try again.',
    'zh-CN': '发送音频失败，请重试',
    'zh-TW': '音訊傳送失敗，請重試',
  },
  service: {
    'en-US': 'Voice service is temporarily unavailable. Please try again.',
    'zh-CN': '语音服务暂不可用，请稍后重试',
    'zh-TW': '語音服務暫時無法使用，請稍後重試',
  },
  untrusted: {
    'en-US': 'Untrusted speech service address',
    'zh-CN': '语音服务地址不可信',
    'zh-TW': '語音服務位址不受信任',
  },
  response: {
    'en-US': 'Invalid service response. Try again.',
    'zh-CN': '服务响应异常，请重试',
    'zh-TW': '服務回應異常，請重試',
  },
  recognition: {
    'en-US': 'Speech recognition failed. Try again.',
    'zh-CN': '语音识别异常，请重试',
    'zh-TW': '語音辨識失敗，請重試',
  },
  empty: {
    'en-US': 'No result received. Try again.',
    'zh-CN': '没有得到结果，请重试',
    'zh-TW': '沒有收到結果，請重試',
  },
  earlyEnd: {
    'en-US': 'Speech recognition ended early. Try again.',
    'zh-CN': '语音识别提前结束，请重试',
    'zh-TW': '語音辨識提早結束，請重試',
  },
  encode: { 'en-US': 'Audio encoding failed', 'zh-CN': '音频编码失败', 'zh-TW': '音訊編碼失敗' },
  streamConnect: {
    'en-US': 'Could not connect to speech recognition. Try again.',
    'zh-CN': '语音识别连接失败，请重试',
    'zh-TW': '語音辨識連線失敗，請重試',
  },
  incomplete: {
    'en-US': 'Dictation did not finish. Try again.',
    'zh-CN': '口述没有完成，请重试',
    'zh-TW': '口述未完成，請重試',
  },
  expired: {
    'en-US': 'Session expired. Open Pressay to sign in again.',
    'zh-CN': '登录已过期，请打开 Pressay 重新登录',
    'zh-TW': '登入已過期，請開啟 Pressay 重新登入',
  },
  quota: {
    'en-US': 'Quota used up. Open Pressay for details.',
    'zh-CN': '本期额度已用完，请打开 Pressay 查看',
    'zh-TW': '本期額度已用完，請開啟 Pressay 查看',
  },
  update: {
    'en-US': 'Update Pressay to continue',
    'zh-CN': '当前版本已不受支持，请更新 Pressay',
    'zh-TW': '目前版本已不受支援，請更新 Pressay',
  },
};

export type VoiceFailureKey = keyof typeof VOICE_FAILURES;

export function voiceFailureText(key: VoiceFailureKey, locale: string): string {
  const copy = VOICE_FAILURES[key] ?? VOICE_FAILURES.service;
  return copy[locale === 'zh-CN' || locale === 'zh-TW' ? locale : 'en-US'];
}
