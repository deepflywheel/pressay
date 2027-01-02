/** Capsule and notice copy: same sentences as Android strings.xml (values / zh-rCN / zh-rTW). */
export const TEXT: Record<string, Record<string, string>> = {
  learn_one: {
    'en-US': '“{word}” added to dictionary',
    'zh-CN': '「{word}」已添加到词典',
    'zh-TW': '「{word}」已加入詞典',
  },
  learn_reading: {
    'en-US': 'New pronunciation for “{word}”',
    'zh-CN': '已为「{word}」记住新读法',
    'zh-TW': '已為「{word}」記住新讀法',
  },
  learn_many: {
    'en-US': 'Added {count} words to dictionary',
    'zh-CN': '已添加 {count} 个词到词典',
    'zh-TW': '已加入 {count} 個詞到詞典',
  },
  learn_changes: {
    'en-US': 'Updated {count} dictionary entries',
    'zh-CN': '已更新 {count} 个词条',
    'zh-TW': '已更新 {count} 個詞條',
  },
  learn_undo: { 'en-US': 'Undo', 'zh-CN': '撤销', 'zh-TW': '復原' },
  learn_all: { 'en-US': 'Undo all', 'zh-CN': '全部撤销', 'zh-TW': '全部復原' },
  learn_done: {
    'en-US': 'Dictionary change undone',
    'zh-CN': '已撤销词典更改',
    'zh-TW': '已復原詞典變更',
  },
  learn_failed: {
    'en-US': 'Could not undo. Check dictionary.',
    'zh-CN': '未能撤销，请到词典查看',
    'zh-TW': '未能復原，請到詞典查看',
  },

  capsuleIdle: { 'en-US': 'Tap to speak', 'zh-CN': '点击说话', 'zh-TW': '點擊開始說話' },
  connecting: { 'en-US': 'Preparing to record…', 'zh-CN': '准备录音…', 'zh-TW': '準備錄音中…' },
  tapToFinish: {
    'en-US': 'Tap again to finish',
    'zh-CN': '再次点击以完成',
    'zh-TW': '再次點擊以完成',
  },
  refining: { 'en-US': 'Refining…', 'zh-CN': '正在整理…', 'zh-TW': '正在整理…' },
  copyResult: { 'en-US': 'Copy', 'zh-CN': '复制', 'zh-TW': '複製' },
  copied: {
    'en-US': 'Not inserted · Copied',
    'zh-CN': '未写入，已复制',
    'zh-TW': '未寫入，已複製',
  },
  copyFailed: {
    'en-US': 'Not inserted · Copy failed',
    'zh-CN': '未写入，复制失败',
    'zh-TW': '未寫入，複製失敗',
  },
  unsupported: {
    'en-US': 'Not available on HarmonyOS yet',
    'zh-CN': '鸿蒙版暂未支持',
    'zh-TW': '鴻蒙版暫未支援',
  },
  rewriteRangeUnreadable: {
    'en-US': 'Couldn’t read the text here. Try again',
    'zh-CN': '读不到这里的文字，请重试',
    'zh-TW': '讀不到這裡的文字，請重試',
  },
  rewriteRangeEmpty: {
    'en-US': 'Nothing here to edit',
    'zh-CN': '这里没有可改写的文字',
    'zh-TW': '這裡沒有可改寫的文字',
  },
  addTranslationLanguages: {
    'en-US': 'Add translation languages in Pressay first',
    'zh-CN': '先在 Pressay 里添加翻译语言',
    'zh-TW': '先在 Pressay 裡加入翻譯語言',
  },
  commandListening: {
    'en-US': 'Say what you want · tap again to finish',
    'zh-CN': '说出要求 · 再次点击以完成',
    'zh-TW': '說出要求 · 再次點擊以完成',
  },
  // `{language}` is filled in by the surface with the same native language name as the picker pills.
  translationListening: {
    'en-US': 'Translating to {language} · tap again to finish',
    'zh-CN': '译为 {language} · 再次点击以完成',
    'zh-TW': '譯為 {language} · 再次點擊以完成',
  },
  selectionUnreadable: {
    'en-US': "This app won't share the selected text",
    'zh-CN': '这个应用不允许读取选中的文字',
    'zh-TW': '這個應用程式不允許讀取選取的文字',
  },
  recordingKept: {
    'en-US': ' · Recording saved in History',
    'zh-CN': '（录音已保存在历史记录）',
    'zh-TW': '（錄音已保存在歷史記錄）',
  },
  keptOriginal: {
    'en-US': 'Operation failed · original text kept',
    'zh-CN': '操作失败，已保留原文',
    'zh-TW': '操作失敗，已保留原文',
  },
  // Command failures by contract action: Android strings.xml error_* (PressayNativeStrings.forAction).
  commandFixInput: {
    'en-US': "Couldn't apply this instruction · try saying it differently",
    'zh-CN': '这条指令没能执行，请换个说法',
    'zh-TW': '這條指令沒能執行，請換個說法',
  },
  commandRetryLater: {
    'en-US': 'Service is busy · try again later',
    'zh-CN': '服务繁忙，请稍后重试',
    'zh-TW': '服務繁忙，請稍後重試',
  },
  commandGiveUp: {
    'en-US': "This action isn't available",
    'zh-CN': '无法执行此操作',
    'zh-TW': '無法執行此操作',
  },
  commandUpdateClient: {
    'en-US': 'Update Pressay to continue',
    'zh-CN': '请更新 Pressay',
    'zh-TW': '請更新 Pressay',
  },
  commandReportDefect: {
    'en-US': 'Something went wrong · update Pressay and try again',
    'zh-CN': '出了点问题，请更新 Pressay 后重试',
    'zh-TW': '出了點問題，請更新 Pressay 後重試',
  },
  commandRereadThenRetry: {
    'en-US': 'Content changed · try again',
    'zh-CN': '内容已更新，请重试',
    'zh-TW': '內容已更新，請重試',
  },
  commandRestartFlow: {
    'en-US': 'This flow has expired',
    'zh-CN': '流程已失效',
    'zh-TW': '流程已失效',
  },
  networkUnavailable: {
    'en-US': 'Check your network connection',
    'zh-CN': '网络不可用，请检查连接',
    'zh-TW': '網路不可用，請檢查連線',
  },
  // Quota and version notices: Android strings.xml quota_* / update_* / version_remind_later.
  quotaLow: { 'en-US': 'Quota running low', 'zh-CN': '额度快用完了', 'zh-TW': '額度快用完了' },
  quotaExhausted: { 'en-US': 'Quota used up', 'zh-CN': '额度用完了', 'zh-TW': '額度用完了' },
  // `{count}` is the number of words left.
  quotaWeekLow: {
    'en-US': '{count} words left this week',
    'zh-CN': '本周额度还剩 {count} 字',
    'zh-TW': '本週額度還剩 {count} 字',
  },
  quotaWeekLowOne: {
    'en-US': '{count} word left this week',
    'zh-CN': '本周额度还剩 {count} 字',
    'zh-TW': '本週額度還剩 {count} 字',
  },
  quotaLowSlow: {
    'en-US': 'Results may take longer once you use up your quota.',
    'zh-CN': '额度用完后，结果可能会慢一些。',
    'zh-TW': '額度用完後，結果可能會慢一些。',
  },
  backupTitle: {
    'en-US': 'Free quota used up',
    'zh-CN': '免费额度已用完',
    'zh-TW': '免費額度已用完',
  },
  asrRetry: { 'en-US': 'Retry', 'zh-CN': '重试', 'zh-TW': '重試' },
  asrCancel: { 'en-US': 'Cancel', 'zh-CN': '取消', 'zh-TW': '取消' },
  asrPending: { 'en-US': 'Recognition failed', 'zh-CN': '识别失败', 'zh-TW': '辨識失敗' },
  asrTransient: {
    'en-US': 'Recognition failed. Leaving discards the recording.',
    'zh-CN': '识别失败，离开后录音将丢弃',
    'zh-TW': '辨識失敗，離開後將捨棄錄音',
  },
  asrRunning: {
    'en-US': 'Recognizing again…',
    'zh-CN': '正在重新识别……',
    'zh-TW': '正在重新辨識……',
  },
  backupSlow: {
    'en-US': 'Taking longer than usual…',
    'zh-CN': '比平常花的时间更长……',
    'zh-TW': '比平常花的時間更長……',
  },
  check_translation: {
    'en-US': 'The original may be incomplete. Check the translation.',
    'zh-CN': '原文可能未识别完整，请核对译文。',
    'zh-TW': '原文可能未辨識完整，請核對譯文。',
  },
  check_raw: {
    'en-US': 'Formatting failed. Check for missing content.',
    'zh-CN': '未能完成整理，内容可能不完整，请核对。',
    'zh-TW': '未能完成整理，內容可能不完整，請核對。',
  },
  check_dictation: {
    'en-US': 'Check for missing content.',
    'zh-CN': '部分内容可能未识别完整，请核对。',
    'zh-TW': '部分內容可能未辨識完整，請核對。',
  },
  upgradePro: { 'en-US': 'Upgrade to Pro', 'zh-CN': '升级 Pro', 'zh-TW': '升級 Pro' },
  updateRequired: {
    'en-US': 'Update Pressay to continue',
    'zh-CN': '请更新 Pressay',
    'zh-TW': '請更新 Pressay',
  },
  updateRecommended: {
    'en-US': 'Update available',
    'zh-CN': '有新版本可更新',
    'zh-TW': '有新版本可更新',
  },
  updateAction: { 'en-US': 'Update', 'zh-CN': '前往更新', 'zh-TW': '前往更新' },
  remindLater: { 'en-US': 'Remind me later', 'zh-CN': '稍后提醒', 'zh-TW': '稍後提醒' },
  // Run preconditions with a way out (Android error_* plus action_open_app / hint_manual_open_app).
  fullExperience: {
    'en-US': 'Enable Full Experience Mode for Pressay to use voice input',
    'zh-CN': '请为 Pressay 开启完整体验模式以使用语音输入',
    'zh-TW': '請為 Pressay 開啟完整體驗模式以使用語音輸入',
  },
  microphonePermission: {
    'en-US': 'Microphone permission required',
    'zh-CN': '请先允许麦克风权限',
    'zh-TW': '請先允許麥克風權限',
  },
  sessionExpired: {
    'en-US': 'Session expired',
    'zh-CN': '登录状态已失效',
    'zh-TW': '登入狀態已失效',
  },
  consentRequired: {
    'en-US': 'Allow data sending in Pressay first',
    'zh-CN': '请先在 Pressay 里完成数据发送同意',
    'zh-TW': '請先在 Pressay 裡完成資料傳送同意',
  },
  openApp: { 'en-US': 'Open Pressay', 'zh-CN': '打开 Pressay', 'zh-TW': '開啟 Pressay' },
  openAppManually: {
    'en-US': 'Open Pressay from your Home Screen',
    'zh-CN': '请从主屏幕打开 Pressay',
    'zh-TW': '請從主畫面開啟 Pressay',
  },
  // Recording time limit (Android status_one_minute_remaining / status_auto_ending); `{seconds}` is filled in.
  durationGentle: {
    'en-US': 'Ending automatically in under a minute',
    'zh-CN': '将在一分钟内自动结束',
    'zh-TW': '將在一分鐘內自動結束',
  },
  durationUrgent: {
    'en-US': 'Ending automatically in {seconds}s',
    'zh-CN': '将在 {seconds} 秒后自动结束',
    'zh-TW': '將在 {seconds} 秒後自動結束',
  },
};
