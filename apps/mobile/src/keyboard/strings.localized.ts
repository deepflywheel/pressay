import type { ReturnKeyType } from './model';

/**
 * Three-language static text built into the keyboard interface (localization three-language baseline).
 *
 * There is not enough extended memory for the keyboard; the entire translation catalog of the host app is not included in the keyboard package. Only the labels drawn by the interface are accepted here.
 * State descriptions determined by native judgment (capsule above and one line above, read-along prompt) distributed with the model, localized to the interface language, not included here.
 */
export interface KeyboardStrings {
  readonly returnKey: Readonly<Record<ReturnKeyType, string>>;
  readonly numericKey: string;
  readonly symbolKey: string;
  /** Return from numeric or symbolic layers to alphabetical layers: Tags follow the layout rather than the interface language. */
  readonly lettersKey: Readonly<Record<'qwerty' | 'pinyin-qwerty', string>>;
  readonly space: string;
  readonly shift: string;
  readonly backspace: string;
  readonly globe: string;
  readonly voice: string;
  readonly addKeyboard: string;
  readonly abort: string;
  readonly aiGenerated: string;
  readonly voiceHint: string;
  readonly secureLocalOnly: string;
  readonly previousPage: string;
  readonly nextPage: string;
  readonly collapse: string;
  readonly expand: string;
  /** Screen-reader value for capsules: Solid microphone = Host app in standby mode, can speak directly; Hollow = Need to switch to the App for this session. */
  readonly capsuleReady: string;
  readonly capsuleSwitchRequired: string;
  /** Guided Learning Bubble: 「Click 🎙 to speak」, the icon is sandwiched between two sections. */
  readonly coachTap: string;
  readonly coachSpeak: string;
  readonly coachCommand: string;
  /** Teaching Bubbles: First, "Press and slide up 🎙", then tap once again and switch to "Do not touch, hold down 🎙". */
  readonly coachHold: string;
  readonly coachHoldNotTap: string;
  /** Voice command entry at the lower left of the interface. */
  readonly writeForMe: string;
  /** Screen-reader labels of the undo / redo key above "Write for me" (icon only on screen). */
  readonly undo: string;
  readonly redo: string;
  /** Translation Target Selection. */
  readonly translationSetup: string;
  readonly addTarget: string;
  readonly swipeToTranslate: string;
  readonly releaseToCancel: string;
  /** Cancel zone label of the rewrite range picker while the finger is on a range. */
  readonly cancel: string;
  /**
   * Rewrite range picker (held "Write for me" key): the two blocks, the title before a block is hit, and the
   * title while the finger is on each block.
   */
  readonly rewriteAll: string;
  readonly rewriteParagraph: string;
  readonly swipeToRewrite: string;
  readonly releaseToRewriteAll: string;
  readonly releaseToRewriteParagraph: string;
  /** Edit layout title (a command run with material is recording): the spoken words are the edit request. */
  readonly speakToEdit: string;
  /** Explanation and button for switching between two pages of teaching. */
  readonly tutorialSwipe: string;
  readonly tutorialVoice: string;
  readonly tutorialNext: string;
  readonly tutorialDone: string;
}

const ZH_CN: KeyboardStrings = {
  returnKey: {
    return: '换行',
    go: '前往',
    join: '加入',
    next: '下一项',
    continue: '继续',
    search: '搜索',
    send: '发送',
    done: '完成',
  },
  numericKey: '123',
  symbolKey: '#+=',
  lettersKey: { qwerty: 'ABC', 'pinyin-qwerty': '拼音' },
  space: '空格',
  shift: '大写',
  backspace: '删除',
  globe: '切换输入法',
  voice: '语音',
  addKeyboard: '添加键盘',
  abort: '取消录音',
  aiGenerated: 'AI 生成',
  voiceHint: '点一下说 · 再点一下结束',
  secureLocalOnly: '安全输入 · 仅本地打字',
  previousPage: '上一页',
  nextPage: '下一页',
  collapse: '收起候选',
  expand: '展开候选',
  capsuleReady: '已就绪，无需切换 App',
  capsuleSwitchRequired: '本次口述需要先切换 App',
  coachTap: '点击',
  coachSpeak: '进行说话',
  coachCommand: '说出指令',
  coachHold: '按住上滑',
  coachHoldNotTap: '不要轻触，按住不放',
  writeForMe: '帮我写',
  undo: '撤销',
  redo: '重做',
  translationSetup: '上滑到 Pressay 添加翻译语言',
  addTarget: '添加语言',
  swipeToTranslate: '上滑翻译',
  releaseToCancel: '松开取消',
  cancel: '取消',
  rewriteAll: '所有文本',
  rewriteParagraph: '这一段',
  swipeToRewrite: '上滑选择改写范围',
  releaseToRewriteAll: '松开以改写所有文本',
  releaseToRewriteParagraph: '松开以改写这一段',
  speakToEdit: '说出修改要求',
  tutorialSwipe: '左右滑动切换键盘',
  tutorialVoice: '点一下语音键开始说，再点一下停止',
  tutorialNext: '下一步',
  tutorialDone: '知道了',
};

const ZH_TW: KeyboardStrings = {
  returnKey: {
    return: '換行',
    go: '前往',
    join: '加入',
    next: '下一項',
    continue: '繼續',
    search: '搜尋',
    send: '傳送',
    done: '完成',
  },
  numericKey: '123',
  symbolKey: '#+=',
  lettersKey: { qwerty: 'ABC', 'pinyin-qwerty': '拼音' },
  space: '空格',
  shift: '大寫',
  backspace: '刪除',
  globe: '切換輸入法',
  voice: '語音',
  addKeyboard: '新增鍵盤',
  abort: '取消錄音',
  aiGenerated: 'AI 生成',
  voiceHint: '點一下說 · 再點一下結束',
  secureLocalOnly: '安全輸入 · 僅本機打字',
  previousPage: '上一頁',
  nextPage: '下一頁',
  collapse: '收起候選',
  expand: '展開候選',
  capsuleReady: '已就緒，無需切換 App',
  capsuleSwitchRequired: '本次口述需要先切換 App',
  coachTap: '點擊',
  coachSpeak: '進行說話',
  coachCommand: '說出指令',
  coachHold: '按住上滑',
  coachHoldNotTap: '不要輕觸，按住不放',
  writeForMe: '幫我寫',
  undo: '還原',
  redo: '重做',
  translationSetup: '上滑到 Pressay 新增翻譯語言',
  addTarget: '新增語言',
  swipeToTranslate: '上滑翻譯',
  releaseToCancel: '放開取消',
  cancel: '取消',
  rewriteAll: '所有文字',
  rewriteParagraph: '這一段',
  swipeToRewrite: '上滑選擇改寫範圍',
  releaseToRewriteAll: '放開以改寫所有文字',
  releaseToRewriteParagraph: '放開以改寫這一段',
  speakToEdit: '說出修改要求',
  tutorialSwipe: '左右滑動切換鍵盤',
  tutorialVoice: '點一下語音鍵開始說，再點一下停止',
  tutorialNext: '下一步',
  tutorialDone: '知道了',
};

const EN: KeyboardStrings = {
  returnKey: {
    return: 'return',
    go: 'go',
    join: 'join',
    next: 'next',
    continue: 'continue',
    search: 'search',
    send: 'send',
    done: 'done',
  },
  numericKey: '123',
  symbolKey: '#+=',
  lettersKey: { qwerty: 'ABC', 'pinyin-qwerty': '拼音' },
  space: 'space',
  shift: 'shift',
  backspace: 'delete',
  globe: 'Next keyboard',
  voice: 'Voice',
  addKeyboard: 'Add keyboard',
  abort: 'Cancel recording',
  aiGenerated: 'AI-generated',
  voiceHint: 'Tap to speak · tap again to finish',
  secureLocalOnly: 'Secure field · local typing only',
  previousPage: 'Previous page',
  nextPage: 'Next page',
  collapse: 'Collapse candidates',
  expand: 'More candidates',
  capsuleReady: 'Ready — no app switch needed',
  capsuleSwitchRequired: 'App switch required before dictation',
  coachTap: 'Tap',
  coachSpeak: 'to speak',
  coachCommand: 'to say a command',
  coachHold: 'Hold and swipe up',
  coachHoldNotTap: "Don't tap. Press and hold",
  writeForMe: 'Write for me',
  undo: 'Undo',
  redo: 'Redo',
  translationSetup: 'Slide up to add a language in Pressay',
  addTarget: 'Add language',
  swipeToTranslate: 'Swipe up to translate',
  releaseToCancel: 'Release to cancel',
  cancel: 'Cancel',
  rewriteAll: 'All text',
  rewriteParagraph: 'This paragraph',
  swipeToRewrite: 'Swipe up to choose what to edit',
  releaseToRewriteAll: 'Release to edit all text',
  releaseToRewriteParagraph: 'Release to edit this paragraph',
  speakToEdit: 'Speak to edit',
  tutorialSwipe: 'Swipe left or right to change keyboards',
  tutorialVoice: 'Tap the voice key to talk, tap again to stop',
  tutorialNext: 'Next',
  tutorialDone: 'Got it',
};

export function keyboardStrings(locale: 'en-US' | 'zh-CN' | 'zh-TW'): KeyboardStrings {
  if (locale === 'zh-CN') return ZH_CN;
  if (locale === 'zh-TW') return ZH_TW;
  return EN;
}
